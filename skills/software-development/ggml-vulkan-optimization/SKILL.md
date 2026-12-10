---
name: ggml-vulkan-optimization
description: "Use when optimizing ggml-vulkan shaders on AMD RDNA."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [llama.cpp, vulkan, ggml-vulkan, rdna3, radv, shaders, optimization]
    related_skills: [llama-cpp]
---

# ggml-vulkan Kernel Optimization (AMD RDNA / RADV)

Workflow for profiling, writing, and verifying Vulkan compute shader optimizations in `llama.cpp` / `ROCmFPX` on AMD RDNA GPUs under Mesa RADV.

## Procedure

1. **Isolate VRAM before benchmarking.** Stop `llama-cpp.service` (`run0 systemctl stop llama-cpp.service`) before a benchmark sweep and restart it afterward, then confirm `/sys/class/drm/card*/device/mem_info_vram_used` is at desktop idle (<2 GiB) — checking VRAM only once at the start misses a server waking up mid-sweep and triggering silent GTT spills that halve prefill throughput.
2. **Profile per-op latency before editing shaders.** Run `llama-bench` with `GGML_VK_PERF_LOGGER=1` in separate prefill (`-p 512 -n 0`) and decode (`-p 0 -n 32`) passes so each pass prints per-op microsecond and GFLOPS breakdowns.
   - For split-PLE models (external n-gram shard), pass `LLAMA_BENCH_PLE=<shard.gguf>` when supported or `--ple <shard.gguf>` in `llama-cli`, with `--lazy-mode auto` so PLE stays off VRAM.
   - High-ROI decode target: unfused MoE `MUL_MAT_ID_VEC` + `GLU` pairs that can be fused into `MOE_UP_GATE_GLU` (`mul_mat_vecq_expert.comp` + `pipeline_expert_glu`).
   - High-ROI prefill target: quantized `MUL_MAT_ID` ops falling back to f16 `mul_mm` instead of coopmat1 int8 `mul_mmq_cm1` (`matmul_id_subgroup_*_q8_1_cm1`).
3. **Eliminate dynamic `const` LUT indexing on RADV.** Dynamic indexing into `const int8_t[]` arrays inside compute shaders causes LLVM AMDGPU to spill to private/scratch memory (often 2–3× slower). Replace small structured codebooks with branchless pure-ALU SWAR bit-manipulation (or `shared` LUTs only when no algebraic form exists).
4. **Match `mul_mat_vecq` load width to scale granularity.** When a quant shares one scale across 16 weights and its block byte size is even, define a `*_packed16` struct in `types.glsl` and set `K_PER_ITER 16` in `mul_mat_vecq.comp` so each iteration uses `uint16_t` loads and converts the scale once per 16 weights.
5. **Keep `mul_mat_vecq_expert.comp` (`GATE_GLU`) VGPR pressure low.** Compute the `up` `group_dot` before loading the `gate` group so only one weight block is live per lane, and tune rows-per-workgroup (e.g. `er = 8` for 4-bit/3-bit blocks on 96-CU RDNA3) to saturate CUs.
6. **Wire every `mul_mmq_cm1` invariant when adding a quant type:**
   - If the quant has `QUANT_R == 1` and `block_a_load` handles 8 weights per `loadr` (`0..3`), add it to `#define LOAD_VEC_A 8` in `mul_mmq_cm1.comp`.
   - For two-scale-per-32-weight formats (`KSCALES = 2`), register the type in all four places: `KSCALES` in `mul_mmq_cm1.comp`, `kscales2 = true` in `ggml_vk_matmul_cm1_int_shmem_support`, `cm1_k_tile`, and `tc_mmq_cm1_int_k_id` in `ggml-vulkan.cpp`.
   - Generate the shader in `vulkan-shaders-gen.cpp` and register it with `cm1_create_mmq` in `ggml-vulkan.cpp`.
7. **Build incrementally with Ninja.** Rebuild `llama-bench` and `llama-cli` in the existing `build-vulkan` directory (`ninja -C build-vulkan llama-bench llama-cli -j16`), ensuring `ccache`, `vulkan-headers`, `spirv-headers`, and `vulkan-loader` are on `PATH` / `CPLUS_INCLUDE_PATH` / `LIBRARY_PATH` if running outside the original devshell.
8. **Run the coherence gate BEFORE benchmarking or committing.** Run `llama-cli --temp 0` on BOTH:
   - a short arithmetic prompt (exercises decode + `MOE_UP_GATE_GLU`), and
   - a >512-token needle-in-a-haystack prompt (exercises full `ub=512` `mul_mmq_cm1` prefill tiles),
   comparing greedy output against the unfused reference (`GGML_VK_DISABLE_MOE_GLU_FUSION=1`).
9. **Benchmark cleanly and commit atomically.** Measure `pp512,pp2048` and `tg128` at `d=0,8192` (`-fa 1 -ctk q4_0 -ctv q4_0 -ub 512 -r 2`), keep local benchmark helper edits unstaged, and record the verified before/after numbers in the commit message. Before changing `llama-server` presets (`ubatch-size`, `ctx-size`, `spec-type`), launch `llama-server` with the exact preset flags, send a completion request, and measure peak `/sys/class/drm/card*/device/mem_info_vram_used` — keep ≥2.5 GiB free VRAM on a desktop GPU so the compositor and browser do not trigger RADV GTT spills or hangs. Whenever `ctx-size` changes on a `llama-server` preset, update every matching agent harness model definition (`contextWindow`/`limit.context` = `ctx - 16k` output headroom, `maxTokens`/`limit.output`, and ctx label in `home/agents.nix`) so harnesses do not exceed the server's context window.
10. **Isolate parallel shader workstreams with git worktrees.** When delegating multiple kernel optimizations in parallel, create one `git worktree` and branch per subagent from the same base commit; have each subagent validate shaders with `glslc` and commit atomically without touching the GPU or main `build-vulkan` tree, then cherry-pick (`git checkout <base> -- ggml && git cherry-pick --no-commit <rev>`), rebuild incrementally, coherence-test, and benchmark each commit **in isolation** against a warm baseline collected in the same idle-VRAM run before keeping only verified wins.

## Pitfalls

- **Never skip the >512-token coherence check after adding a `mul_mmq_cm1` kernel** — a missing `LOAD_VEC_A 8` guard on a `QUANT_R == 1` type makes `loadr` run `0..7` instead of `0..3`, reading out-of-bounds and producing repeated garbage tokens while `llama-bench` still reports high throughput.
- **Never index `const` LUT arrays dynamically inside hot Vulkan loops on RADV** — it silently spills to scratch memory and masks fusion gains until replaced with pure-ALU SWAR or `shared` memory.
- **Check `ggml_vk_can_fuse_moe_glu` alignment guards** — 64-weight-group expert kernels (`BLOCKS_PER_GROUP 2u` on 32-weight blocks) require `wu->ne[0] % 64 == 0` in addition to `pipeline_expert_glu[0][wu->type]`.
- **Never run parallel shader subagents in the same worktree or against the same GPU** — concurrent edits collide on `ggml-vulkan.cpp` / `types.glsl`, and concurrent GPU runs contaminate timings and trigger GTT spills.
- **Update `ggml-vulkan-common.h` declarations whenever a `ggml_vk_*` helper changes signature** — shader-only `glslc` checks will not catch C++ header/definition mismatches (e.g. `void` vs `bool` for scale-folding fusions) until full compilation.
- **Do not assume theoretically better RDNA3 tiling/wave configs win without isolated measurement** — on RDNA3, `GATED_DELTA_NET` wave32 + `COLS_PER_LANE=2` regresses vs wave64, small-M `F32` `MUL_MAT_VEC` (`m <= 256`) loses to shmem/barrier overhead under `DMMV_WG_SIZE_LARGE`, and sinking extra shifts into `mul_mmq_cm1` `block_a_to_shmem` can outweigh wider packed loads.
- **Never budget `llama-server` VRAM from `llama-bench` or comments alone** — `llama-bench` omits full server slot KV + speculative draft contexts, and `spec-type = draft-mtp` allocates a separate draft context/compute buffer (`+1.2–1.9 GiB` VRAM on 35B MoE models, not tens of MiB); leaving `<1.5 GiB` VRAM headroom on a desktop GPU causes RADV to spill to GTT and hang or crash under desktop load.
- **Always sync agent harness context limits when changing server `ctx-size`** — changing `ctx-size` in `services.nix` without updating `contextWindow`/`limit.context`, `maxTokens`/`limit.output`, and labels in `home/agents.nix` leaves harnesses advertising stale larger windows and failing on long sessions.
- **Check upstream `llama.cpp` base recency before rebasing a fork** — compare `git log` and key ops (e.g. `TOP_K_MASK`, `mul_mat_vecq_expert.comp`) on the target remote before `git rebase --onto`; an upstream repo's `main` branch can lag behind a newer `llama.cpp` integration branch and silently downgrade kernels if rebased onto blindly.
