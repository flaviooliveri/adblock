# Local Ad Blocker

A Chrome extension that blocks ad requests on your machine. Chrome matches the rules itself. The extension does not download filter lists, and it never sends browsing, URLs, or telemetry to any server.

Chrome runs JavaScript. The popup is written in TypeScript and compiled to JavaScript in `dist/popup.js`. The filter compiler is also TypeScript, and it runs in Node when you build. It does not run in the browser. The rules Chrome loads are JSON.

## Privacy

- Blocking uses Manifest V3 `declarativeNetRequest` **static** rules only. The rules ship inside the extension.
- The only permission is `declarativeNetRequest`. There are no host permissions, no `webRequest` listener, and no `declarativeNetRequestFeedback` permission (that API reports which request matched).
- There is no background service worker. Static rules do not need one, and there is nowhere in the extension that calls `fetch`.
- The popup asks Chrome which local rulesets are enabled and how many more static rules this browser can still enable. That answer is extension state, not your browsing history.
- There is no account, no analytics, and no backend.

## Load the extension

Chrome 120 or newer.

1. Install dependencies and build the folder Chrome loads:

   ```bash
   npm install
   npm run build
   ```

2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked**.
5. Choose the `dist` directory inside this repo (the directory that contains `manifest.json`).

The sample list blocks requests to a few well-known ad hosts, including `doubleclick.net`, `googlesyndication.com`, `googleadservices.com`, `amazon-adsystem.com`, `adnxs.com`, `criteo.com`, `taboola.com`, and `outbrain.com`. The full set is `filters/easylist-sample.txt`. With no resource-type option on a filter, Chrome blocks every request type except a top-level page navigation (`main_frame`). Ads embedded in a page are blocked. Typing an ad host into the address bar can still open.

Open the toolbar popup to confirm the `sample_ads` ruleset is on. Nothing in that popup leaves the browser.

## Rules

`filters/easylist-sample.txt` is a small checked-in list in EasyList syntax. `npm run compile` reads that file and writes `rules/rules.json`. `npm run build` compiles the popup and copies the manifest, popup, icons, and rules into `dist/`. Load `dist/` after every build.

The compiler keeps network filters it can represent as a `urlFilter`:

- `||host^` and other anchored patterns, including `@@` exceptions
- type options such as `$script` and `$image`, party options (`$third-party`), `$domain=`, `$match-case`, and `$important`

It skips comments, element-hiding lines (`##`, `#@#`), regular expressions, and options it cannot represent (redirects, `csp`, `removeparam`, and anything else unknown). Skipping a line is safer than shipping a rule that blocks the wrong thing. Regex rules are also skipped because Chrome caps those separately (`MAX_NUMBER_OF_REGEX_RULES`, 1,000) and this extension does not ship any.

`npm test` typechecks the project and checks that `rules/rules.json` is exactly what the compiler emits for the sample list.

### Chrome's static rule cap

Current Chrome (120 and later) limits static `declarativeNetRequest` rules as follows:

| Limit | Value | What it means |
| --- | ---: | --- |
| `GUARANTEED_MINIMUM_STATIC_RULES` | 30,000 | Rules an extension is guaranteed across its enabled static rulesets |
| `MAX_NUMBER_OF_STATIC_RULESETS` | 100 | Ruleset files the manifest may declare |
| `MAX_NUMBER_OF_ENABLED_STATIC_RULESETS` | 50 | Rulesets that may be enabled at once |

This extension declares one enabled ruleset, `sample_ads`. The compiler refuses a cap above 30,000 and, by default, stops at 30,000. Rules beyond that guarantee depend on a global pool shared with every other extension. Call `chrome.declarativeNetRequest.getAvailableStaticRuleCount()` to see what a particular browser can still enable. The popup shows that number. It is not a reason to ship more than 30,000 rules.

Before Chrome 120 an extension could declare only 50 static rulesets and enable 10 of them. The 30,000-rule guarantee dates from Chrome 89. `minimum_chrome_version` is 120 so the limits in this table are the ones that apply. Source: [Chrome declarativeNetRequest rule limits](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#limits).

### Regenerate the rules

```bash
npm run compile
```

That reads `filters/easylist-sample.txt` and overwrites `rules/rules.json`. Pass flags through npm:

```bash
npm run compile -- --input filters/easylist-sample.txt --output rules/rules.json --max 30000
```

`--max` must be an integer from 1 to 30000. Then run `npm test` and `npm run build` before loading the extension again.

### Update the list from CI or a later agent

Do this in a pull request. The extension still must not download the list.

1. On a new branch, replace or extend the checked-in EasyList-style file. A job may download a public list **in CI**, on the build machine. Commit that snapshot into the repo. Do not add a runtime fetch to the extension.
2. Rerun the compiler: `npm run compile -- --input filters/your-list.txt --output rules/rules.json`.
3. Run `npm test` and `npm run build`.
4. Commit the filter file and `rules/rules.json`.
5. Open a pull request. The rule diff is the review. Merging it updates the default branch; the next load uses a freshly built `dist/` that contains those rules.

If the compiler prints `truncated` greater than 0, the list does not fit in the 30,000-rule guarantee. Say in the pull request how many network filters were dropped (the compiler keeps the first 30,000 valid rules in file order). Do not raise `--max` past 30,000. Splitting one list across several enabled rulesets does not raise the guarantee; the 30,000 applies to every enabled static rule together.

## Layout

| Path | Role |
| --- | --- |
| `src/popup.ts` | Popup source. Compiles to JavaScript. |
| `public/` | Manifest, popup page, icons. Copied into `dist/`. |
| `filters/easylist-sample.txt` | Checked-in sample list. |
| `scripts/compile-rules.ts` | Compiler. Runs in Node. |
| `rules/rules.json` | Compiler output. Checked in. Copied into `dist/rules/`. |
| `dist/` | Unpacked extension. Build output, not committed. |

## Scripts

| Command | Effect |
| --- | --- |
| `npm run compile` | Regenerates `rules/rules.json`. |
| `npm run build` | Compiles TypeScript and writes `dist/`. |
| `npm test` | Typechecks and checks the compiler, including the checked-in rules. |
