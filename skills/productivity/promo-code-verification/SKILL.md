---
name: promo-code-verification
description: "Use when asked for promo, coupon, or discount codes."
version: 0.1.0
author: Hermes Agent
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [Shopping, Coupons, Discounts, Verification, Web]
    related_skills: [product-price-monitor, blocked-page-recovery]
---

# Promo Code Verification

Find discount codes for a merchant and prove they are live before recommending
any. Coupon-aggregator sites are SEO farms that keep year-old dead codes at
the top of the page; only the merchant's own systems count as validation.

## When to Use

- "Look for promo codes for <merchant>" / "any coupons for this?"
- Choosing the code to apply before a purchase or renewal.

Don't use for: recurring price watches (product-price-monitor).

## Procedure

### 1. Collect candidates — by trust, not search rank

1. **Merchant's own pages.** Sponsor/partner pages publish official codes with
   terms: `/<brand>` and `/p/<creator>` partner pages, promotions/blog posts.
   These stay live and carry the fine print ("first month, new customers").
2. **Merchant's community.** Subreddit/Discord staff posts announce event and
   launch codes with expiry windows; scan recent posts for "<product> code".
   Reddit RSS works headless when `.json`/`old.reddit` are gated — URL patterns
   in `references/spa-validator-testing.md`.
3. **Partner communities.** Creators of the product republish their affiliate
   code; terms match the official ones.
4. **Coupon aggregators, last.** Harvest candidate code NAMES only; treat every
   "% off" headline as unverified; expect expired junk among the top picks.

### 2. Verify each candidate in the merchant's own validator

Target the pre-checkout configurator/cart — add the smallest real product, find
the promo field, apply each candidate. No purchase needed.

- Capture the accept/reject message verbatim.
- Apply one junk control code. If junk "applies", the field is a no-op and the
  whole pass is meaningless.
- SPA configurators are scriptable from browser_console: set the input with the
  native value setter, dispatch `input`, click APPLY, read the result node.
  Snippets: `references/spa-validator-testing.md`.
- Check whether acceptance fired a network request. Client-side acceptance
  validates against the site's maintained code list — the best live signal
  available, and worth labeling as such.

### 3. Know where verification stops — and say so

Billing/checkout paths are frequently gated by bot protection; the pre-checkout
configurator usually is not. If the final checkout is unreachable, report the
boundary: "the site accepted the code in its validator; not confirmed at
checkout." Never upgrade configurator acceptance to "you will save X%".

### 4. Report

- Table: verified-live codes first, then dead candidates (each "as checked
  <observation time>").
- State the observation time; codes expire without notice.
- Mechanics per recommendation: % off FIRST invoice only; new orders / new
  customers; billing-cycle limits; renewals revert to list price. Quote a
  percentage only when an official page states it.
- Timing: event sales (Black Friday, launch promos) carry the deep discounts
  (up to ~50%); routine codes run ~25%. If the purchase can wait for a known
  event window, say so.
- Recommend ONE primary code (most official / best documented) plus alternates.

## Pitfalls

- Aggregator "50% off" headlines are usually a past event code; list dead
  codes explicitly so the user stops wasting time on them.
- Event/launch codes are retired silently — never carry last season's code
  forward without re-verifying it in the validator.
- Distinguish "site accepted the code today" from "code works at checkout";
  client-side validators can accept codes the billing system still rejects
  (e.g. new-customer terms on an existing account).
- For returning customers, prefer codes without new-customer terms and note
  that support sometimes issues account-specific codes on request.
- A Turnstile checkbox that keeps resetting means the automated session is
  flagged — two attempts, then pivot: another surface of the same site, an
  archive route, or report the gap. Don't grind it.

## Verification checklist

- [ ] Every recommended code was applied in the merchant's own validator this
      session (or is explicitly marked unverified, with the reason).
- [ ] One junk control was tested (or why not, stated).
- [ ] Dead candidates listed; verified vs listed clearly separated.
- [ ] Mechanics + observation time included; one primary code recommended.
