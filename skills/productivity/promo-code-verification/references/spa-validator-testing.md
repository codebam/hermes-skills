# SPA Validator Testing — Promo Codes

Browser-console snippets for applying promo codes on SPA storefronts
(Nuxt/Vue/React). Run via `browser_console` on the page where the promo field
is visible. Many sites validate client-side against a bundled code list — no
network call — so read the verdict from the DOM.

## Find the promo input

```js
[...document.querySelectorAll('input')].map((i,x)=>x+': type='+i.type+' ph='+(i.placeholder||'')+' val='+i.value)
```

Pick the text input near "Promo Code". Find by `type`, not by value — a
successful apply usually CLEARS the field, so value-based lookups fail on the
second run.

## Apply one code and read the verdict

```js
(async () => {
  const inp = [...document.querySelectorAll('input')].find(i => i.type === 'text');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, 'CODE');                       // native setter bypasses framework value traps
  inp.dispatchEvent(new Event('input', {bubbles: true}));
  [...document.querySelectorAll('button')].find(b => /apply/i.test(b.innerText)).click();
  await new Promise(r => setTimeout(r, 1300));    // let the result render
  const t = document.body.innerText;
  const i = t.indexOf('Promo Code', t.indexOf('Billing Options'));
  const m = t.slice(i, i + 140).replace(/\s+/g,' ').match(/Code [^!]*(?:applied|invalid)[^.]*/);
  return m ? m[0] : t.slice(i, i + 140);
})()
```

Adjust the message regex to the site's own wording once seen (e.g. "applied!"
/ "is invalid!").

## Batch-test candidates

Loop the helper over a candidate list with ~1.3s between applies so the result
node settles. Include one bogus control code — if it reports as applied, the
validator does not discriminate and the pass is worthless.

```js
(async () => {
  const inp = [...document.querySelectorAll('input')].find(i => i.type === 'text');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  const results = [];
  const tryCode = async (code) => {
    setter.call(inp, code); inp.dispatchEvent(new Event('input', {bubbles: true}));
    [...document.querySelectorAll('button')].find(b => /apply/i.test(b.innerText)).click();
    await new Promise(r => setTimeout(r, 1300));
    const t = document.body.innerText;
    const i = t.indexOf('Promo Code', t.indexOf('Billing Options'));
    const seg = t.slice(i, i + 140).replace(/\s+/g,' ');
    const m = seg.match(/Code [^!]*(?:applied|invalid)[^.]*/);
    results.push(code + ' => ' + (m ? m[0] : seg));
  };
  for (const c of ['CANDIDATE1','CANDIDATE2','XOQPNOTREAL']) { await tryCode(c); }
  return JSON.stringify(results, null, 1);
})()
```

## Client-side vs API validation

```js
const before = performance.getEntriesByType('resource').length;
// ... apply one code ...
const news = performance.getEntriesByType('resource').slice(before)
  .map(r => r.name).filter(n => /\/api\//.test(n));
```

No new `/api/` request after an apply = the check is client-side against a
bundled list. Report that nuance: acceptance is the site's maintained code
list speaking, which is still the best live signal, but not proof the billing
system will honor it at checkout.

## Community scan (sourcing step)

Reddit RSS serves full post text headlessly when `.json` endpoints and
`old.reddit.com` are gated (fetch the URLs with `web_extract`):

- Newest posts: `https://www.reddit.com/r/<sub>/new/.rss`
- Search: `https://www.reddit.com/r/<sub>/search.rss?q=<term>&restrict_sr=1&sort=new&limit=25`

Merchant staff posts surface event codes with expiry windows; note the expiry
language and re-verify before reusing any code seen there.
