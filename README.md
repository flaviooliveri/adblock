# Local Ad Blocker

A Chrome extension that blocks ad requests on your machine. Chrome matches the rules itself. The extension does not download filter lists, and it never sends browsing, URLs, or telemetry to any server.

Chrome runs JavaScript. The popup is written in TypeScript and compiled to JavaScript in `dist/popup.js`. The filter compilers are also TypeScript, and they run in Node when you build. They do not run in the browser. Network rules are JSON. Element hiding is a CSS file.

## Privacy

- Network blocking uses Manifest V3 `declarativeNetRequest` **static** rules packaged in the extension. Pause turns that ruleset off. Allowing a site adds a dynamic `allowAllRequests` rule for that hostname. Right-clicking an ad can add a dynamic `block` rule for that ad's hostname. Those dynamic rules stay on the machine. They are not written into `filters/lists.txt`, `filters/cosmetic.txt`, `rules/rules.json`, or `cosmetic/hide.css`.
- The toolbar icon shows how many requests Chrome blocked on the current tab. Chrome keeps that count. The extension does not receive the blocked URLs, does not store them, and does not show them. While blocking is paused, the icon says Off.
- Element hiding reads the packaged `hide.css` at `document_start` and applies it on the page. The same content script removes that sheet when blocking is paused or the site is on the allow list. A second style element hides selectors you added from the right-click menu, and the popup can remove those selectors. The script compares the page host with the saved hostnames. It does not store the page address and does not send it anywhere. Pages can request the packaged stylesheet. It is a list of selectors, not browsing data.
- Permissions are `declarativeNetRequest`, `storage`, `activeTab`, `contextMenus`, and host access for http and https pages. Storage holds the pause flag, the hostnames you allowed, and the hostnames and selectors you blocked from the menu. Host access lets the popup name the current site and lets element hiding run. There is no `webRequest` listener and no `declarativeNetRequestFeedback` permission. The extension does not keep a list of pages you visited.
- The service worker applies pause, the allow list, menu blocks, and the badge. It does not call `fetch`.
- The popup shows the blocked count for this tab, the pause control, the allow list, and the rules you added from the menu. It does not list addresses Chrome blocked.
- There is no account, no analytics, and no backend.
- A GitHub Action can download EasyList and EasyPrivacy when it refreshes the checked-in snapshot. That download runs on GitHub's runner. It is not part of the extension.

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

The shipped rules are a snapshot of [EasyList](https://easylist.to/easylist/easylist.txt) and [EasyPrivacy](https://easylist.to/easylist/easyprivacy.txt), chosen to fit Chrome's 30,000-rule guarantee. The snapshot prefers whole-host blocks of the most common ad and tracker hosts, including DoubleClick, Google syndication, Amazon ads, Taboola, and common trackers such as Google Analytics. With no resource-type option on a filter, Chrome blocks every request type except a top-level page navigation (`main_frame`). Ads and trackers embedded in a page are blocked. Typing an ad host into the address bar can still open.

The same lists also supply generic element-hiding rules. The extension keeps selectors that are a single id and/or classes, up to 15,000 of them, preferring selectors that appear most often. Chrome hides those elements with the packaged stylesheet. Domain-specific, attribute, and procedural filters are not included: one global sheet cannot limit them to one site, and those selectors are slower to match. Ad frames are still blocked by the network rules.

Open the toolbar popup to pause blocking, allow the current site, or remove a rule you added from the menu. Right-click an ad and choose **Block this ad**. That stores the ad's hostname and, when the element has a specific id or class, a selector. Both stay in `chrome.storage.local`. The page address is not stored. The icon count is requests Chrome blocked on that tab. Nothing in the popup leaves the browser.

## Rules

`filters/lists.txt` is the checked-in compiler input, in EasyList syntax. It is the selected snapshot, not a raw dump of the upstream lists. `npm run compile` reads that file and writes `rules/rules.json`. `npm run build` compiles the popup and copies the manifest, popup, icons, and rules into `dist/`. Load `dist/` after every build.

The lists are EasyList and EasyPrivacy. Their licence is published at <https://easylist.to/pages/licence.html>. The extension ships the compiled rules. It does not contact easylist.to, a popularity list, or any other server.

The compiler keeps network filters it can represent as a `urlFilter`:

- `||host^` and other anchored patterns, including `@@` exceptions
- type options such as `$script` and `$image`, party options (`$third-party`), `$domain=`, `$match-case`, and `$important`

It skips comments, element-hiding lines (`##`, `#@#`), regular expressions, and options it cannot represent (redirects, `csp`, `removeparam`, and anything else unknown). Skipping a line is safer than shipping a rule that blocks the wrong thing. Regex rules are also skipped because Chrome caps those separately (`MAX_NUMBER_OF_REGEX_RULES`, 1,000) and this extension does not ship any.

`filters/cosmetic.txt` is the element-hiding input. `npm run compile` also writes `cosmetic/hide.css` from that file. The build copies it to `dist/hide.css`. The cosmetic cap is 15,000 fast selectors, separate from the 30,000 network-rule guarantee.

`npm test` typechecks the project and checks that `rules/rules.json` and `cosmetic/hide.css` are exactly what the compilers emit for the checked-in lists.

### Chrome's static rule cap

Current Chrome (120 and later) limits static `declarativeNetRequest` rules as follows:

| Limit | Value | What it means |
| --- | ---: | --- |
| `GUARANTEED_MINIMUM_STATIC_RULES` | 30,000 | Rules an extension is guaranteed across its enabled static rulesets |
| `MAX_NUMBER_OF_STATIC_RULESETS` | 100 | Ruleset files the manifest may declare |
| `MAX_NUMBER_OF_ENABLED_STATIC_RULESETS` | 50 | Rulesets that may be enabled at once |

This extension declares one enabled ruleset, `ads`. The compiler refuses a cap above 30,000 and, by default, stops at 30,000. Rules beyond that guarantee depend on a global pool shared with every other extension. Call `chrome.declarativeNetRequest.getAvailableStaticRuleCount()` to see what a particular browser can still enable. The popup shows that number. It is not a reason to ship more than 30,000 rules.

Before Chrome 120 an extension could declare only 50 static rulesets and enable 10 of them. The 30,000-rule guarantee dates from Chrome 89. `minimum_chrome_version` is 120 so the limits in this table are the ones that apply. Source: [Chrome declarativeNetRequest rule limits](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#limits).

### Regenerate the rules

```bash
npm run compile
```

That reads `filters/lists.txt` and overwrites `rules/rules.json`. Pass flags through npm:

```bash
npm run compile -- --input filters/lists.txt --output rules/rules.json --max 30000
```

`--max` must be an integer from 1 to 30000. Then run `npm test` and `npm run build` before loading the extension again.

`npm run import` is the refresh step. It downloads EasyList, EasyPrivacy, and the [Tranco](https://tranco-list.eu/) top-million list **in Node**, writes a new `filters/lists.txt` and `filters/cosmetic.txt`, and reruns both compilers. Nothing in that command is part of the extension. The network import keeps one general whole-host block per host (`||host^`, plus party or resource-type options the compiler understands). It orders hosts by how often the two lists mention them, then by Tranco rank of that host or its site. A rank on a shared platform such as `amazonaws.com` or `cloudfront.net` is not copied onto every bucket. Exceptions (`@@`) that name a selected host are kept when they fit in the same 30,000 rules. Site-specific `$domain=` blocks, regular expressions, and options the compiler does not represent are left out. The cosmetic import keeps generic fast selectors, up to 15,000.

### Refresh the lists

`.github/workflows/refresh-lists.yml` is the refresh job. It runs on GitHub, not in the browser. The extension still does not download a list.

The job runs every Monday at 12:00 UTC (7:00 AM America/Toronto in winter, 8:00 AM during daylight saving time) and when someone starts **Refresh filter lists** from the Actions tab. The schedule runs only after this workflow is on the default branch.

It checks out `main`, runs `npm run import` and `npm test`, and opens a pull request only when `rules/rules.json` or `cosmetic/hide.css` changed. That pull request also includes `filters/lists.txt` and `filters/cosmetic.txt`, because those files are what the compiler reads. If the compiled files are unchanged, it opens nothing and pushes nothing. Raw upstream dumps are not committed.

To refresh by hand, use a branch and a pull request. Do not push the refresh straight to the default branch.

1. Start from the default branch and create a new branch.
2. Run `npm run import`. That downloads the current public lists on that machine, rewrites `filters/lists.txt` and `filters/cosmetic.txt`, and reruns the compilers into `rules/rules.json` and `cosmetic/hide.css`.
3. Run `npm test` and `npm run build`.
4. Commit `filters/lists.txt`, `filters/cosmetic.txt`, `rules/rules.json`, and `cosmetic/hide.css`. Leave the raw upstream dumps out of the commit.
5. Push the branch and open a pull request. The rule diff is the review. The pull-request workflow runs the compilers and the tests, and fails if `rules/rules.json` or `cosmetic/hide.css` does not match its checked-in input.
6. Merging updates the default branch. The next load uses a freshly built `dist/` that contains those rules.

If the compiler prints `truncated` greater than 0, the checked-in input does not fit in the 30,000-rule guarantee. Say in the pull request how many network filters were dropped (the compiler keeps the first 30,000 valid rules in file order, and the import writes that file with the most common hosts first). Do not raise `--max` past 30,000. Splitting one list across several enabled rulesets does not raise the guarantee; the 30,000 applies to every enabled static rule together.

## Layout

| Path | Role |
| --- | --- |
| `src/popup.ts` | Popup source. Compiles to JavaScript. |
| `src/background.ts` | Service worker. Applies pause, allow rules, menu blocks, and the badge. |
| `src/cosmetic.ts` | Content script. Hides elements, including selectors you added, and records the right-clicked ad. |
| `src/controls.ts` | Pause, allow-list, menu-block, and badge decisions. No Chrome calls. |
| `public/` | Manifest, popup page, icons. Copied into `dist/`. |
| `filters/lists.txt` | Checked-in network-rule input. Selected EasyList and EasyPrivacy rules. |
| `filters/cosmetic.txt` | Checked-in element-hiding input. |
| `scripts/compile-rules.ts` | Network-rule compiler. Runs in Node. |
| `scripts/compile-cosmetic.ts` | Stylesheet compiler. Runs in Node. |
| `scripts/import-lists.ts` | Downloads the public lists in Node and writes both filter inputs. |
| `rules/rules.json` | Network-rule output. Checked in. Copied into `dist/rules/`. |
| `cosmetic/hide.css` | Stylesheet output. Checked in. Copied to `dist/hide.css`. |
| `dist/` | Unpacked extension. Build output, not committed. |
| `.github/workflows/refresh-lists.yml` | Weekly and manual list refresh. Runs on GitHub and opens a pull request only when the compiled files change. |
| `.github/workflows/ci.yml` | Runs the compilers and tests on pull requests. |

## Scripts

| Command | Effect |
| --- | --- |
| `npm run import` | Downloads EasyList and EasyPrivacy, writes both filter inputs, and regenerates the network rules and the stylesheet. |
| `npm run compile` | Regenerates `rules/rules.json` and `cosmetic/hide.css` from the checked-in lists. |
| `npm run build` | Compiles TypeScript and writes `dist/`. |
| `npm test` | Typechecks and checks the compiler, including the checked-in rules. |
