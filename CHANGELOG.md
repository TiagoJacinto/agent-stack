# Changelog

## [3.1.0](https://github.com/TiagoJacinto/agent-stack/compare/create-better-agent-stack-v3.0.0...create-better-agent-stack-v3.1.0) (2027-01-01)


### Features

* choose strictness and contents on a termcn configurator screen ([32825e6](https://github.com/TiagoJacinto/agent-stack/commit/32825e6f8c0125bcd7cf2d5b4f1e8b33f6e2b712))
* combine strictness levels with Include presets ([7e79196](https://github.com/TiagoJacinto/agent-stack/commit/7e79196991605e8657f0c3d33f63c6b478ad0ff1))
* combine strictness with Include presets on a termcn configurator ([bb448ae](https://github.com/TiagoJacinto/agent-stack/commit/bb448aebe1a6f3c2efff5f974a693a78eea89e19))


### Bug Fixes

* bound long notices and scroll overflowing details ([88d77c5](https://github.com/TiagoJacinto/agent-stack/commit/88d77c5dbab34f8906f17b7302af1c8675c3e1ed))
* keep long directory notices within terminal layout ([6788748](https://github.com/TiagoJacinto/agent-stack/commit/6788748bef3f937397f18752826ab58e2671d0b6))
* keep merge manager label readable ([76b9a11](https://github.com/TiagoJacinto/agent-stack/commit/76b9a110353745cf37e3246dc33cb7138ce8e66f))
* keep rating removals and terminal feedback consistent ([d67f9c5](https://github.com/TiagoJacinto/agent-stack/commit/d67f9c54352af21429f256241f8d03a5c481e3fe))
* preserve configurator choices and release policy ([681ee0c](https://github.com/TiagoJacinto/agent-stack/commit/681ee0ca5c0f5cb5936afa5519d5b9657e75b7b1))
* preserve input and failure layout across review and resize ([8667020](https://github.com/TiagoJacinto/agent-stack/commit/8667020b5f80eec7e4cf789bdceae0766145599c))
* refuse ambiguous merges, pack a Node 24 CLI, and fail check fast without pnpm ([9279d78](https://github.com/TiagoJacinto/agent-stack/commit/9279d78d754e2bfc842fb265c4f3b726098ed759))
* stabilize configurator rendering and terminal handling ([a741b05](https://github.com/TiagoJacinto/agent-stack/commit/a741b055d5f141457ee45519d09f4ff086794025))
* take the Minimum fixture agentStackVersion from package.json ([46f6ebf](https://github.com/TiagoJacinto/agent-stack/commit/46f6ebfaceb1826f538b41a3fb5f9b6c89ffbb94))
* take the Minimum fixture agentStackVersion from package.json ([996a3cb](https://github.com/TiagoJacinto/agent-stack/commit/996a3cb689707a64d2dea97e521815682cb0bd94))
* wrap failure output by terminal column width ([4c994a6](https://github.com/TiagoJacinto/agent-stack/commit/4c994a680783c881d56b636aa19cec442789bd7d))

## [3.0.0](https://github.com/TiagoJacinto/agent-stack/compare/create-better-agent-stack-v2.1.0...create-better-agent-stack-v3.0.0) (2027-01-01)


### ⚠ BREAKING CHANGES

* replace compatibility prompt scenarios with noninteractive rejection
* migrate merge acceptance scenarios to flags
* migrate target validation to noninteractive flags
* migrate React scenarios to flags
* migrate property testing scenario to flags
* migrate feature selection scenarios to flags
* migrate Bun package manager scenario to flags
* migrate individual feature selection to flags
* remove obsolete piped ratings helper
* migrate unrated project scenario to flags
* migrate interactive ratings scenario to flags
* reject piped answers in rating flows
* replace piped feature chooser scenario with flags
* align acceptance scenarios with flags-only non-TTY mode
* interactive answers are no longer read from piped stdin; use flags for non-TTY runs.

### Features

* add manifest and command inventory contracts ([#54](https://github.com/TiagoJacinto/agent-stack/issues/54)) ([#62](https://github.com/TiagoJacinto/agent-stack/issues/62)) ([b9117ad](https://github.com/TiagoJacinto/agent-stack/commit/b9117add478ccfbd001012d6a3f97bef12de77f9))
* add tui configurator and automatic verification ([5ecdf05](https://github.com/TiagoJacinto/agent-stack/commit/5ecdf05d2051052cbe1850c86a6c538bd3b7e3b8))
* define capability dependency resolution semantics ([#52](https://github.com/TiagoJacinto/agent-stack/issues/52)) ([#59](https://github.com/TiagoJacinto/agent-stack/issues/59)) ([b356b27](https://github.com/TiagoJacinto/agent-stack/commit/b356b275c1885e63891c87b8f0c0839484b32ae2))
* finish the one-screen configurator (WIP: full check red) ([22a975d](https://github.com/TiagoJacinto/agent-stack/commit/22a975d3418e27514417bf09cf17202774c19290))
* make control-plane generation merge-safe and idempotent ([#58](https://github.com/TiagoJacinto/agent-stack/issues/58)) ([c2f2ccf](https://github.com/TiagoJacinto/agent-stack/commit/c2f2ccfac7af9ff1a144adb97c47b0bdd2b7952e))
* register control-plane, route, UI, and verification capabilities ([#55](https://github.com/TiagoJacinto/agent-stack/issues/55)) ([#61](https://github.com/TiagoJacinto/agent-stack/issues/61)) ([6dc8154](https://github.com/TiagoJacinto/agent-stack/commit/6dc815416558bf94fa8779a7fff6210eaf28dbd9))
* replace the tui configurator with a one-screen OpenTUI UI ([fb815be](https://github.com/TiagoJacinto/agent-stack/commit/fb815be6332e433f1fc910741bf3f33888952420))
* scaffold runnable control-plane template and routes ([0e4dcec](https://github.com/TiagoJacinto/agent-stack/commit/0e4dcec1a39d6cdda68ae95517b20683e3346192))
* scaffold runnable control-plane template and routes ([#56](https://github.com/TiagoJacinto/agent-stack/issues/56)) ([bafb2ca](https://github.com/TiagoJacinto/agent-stack/commit/bafb2caa72168b40429bbf034b39df1922a9c941))
* scaffold runnable control-plane template and routes ([#56](https://github.com/TiagoJacinto/agent-stack/issues/56)) ([ed7e7e2](https://github.com/TiagoJacinto/agent-stack/commit/ed7e7e2b67abb3d4ecc4d9cdddcd3a49f793f9b3))


### Bug Fixes

* address control-plane review findings ([6a5e932](https://github.com/TiagoJacinto/agent-stack/commit/6a5e9329681c5ccbb635c9a5d1486b2f2ddc6e63))
* align preset review with generation ([3360752](https://github.com/TiagoJacinto/agent-stack/commit/33607527cca15a4cd90d6fb203adee505d301970))
* clear configurator frame before redraw ([e8922f3](https://github.com/TiagoJacinto/agent-stack/commit/e8922f3e286d5765a1c97203cd63b85514197cab))
* collect the merge directory on the one-screen configurator ([9df91cd](https://github.com/TiagoJacinto/agent-stack/commit/9df91cd6a9ccd8fee2147c9ba82fad9b9f10df30))
* detect Bun merges from package.json and lockfiles ([5260aee](https://github.com/TiagoJacinto/agent-stack/commit/5260aee7a22b1e09913094e859b0ad1677447318))
* detect the merge package manager once and keep on-screen choices ([9971ad5](https://github.com/TiagoJacinto/agent-stack/commit/9971ad519ebe1de5d282317009b9b5e320e4390e))
* isolate the pnpm bootstrap and close the remaining review gaps ([58d17f5](https://github.com/TiagoJacinto/agent-stack/commit/58d17f50375c050d8d6955c197e85da90ae9c917))
* keep Bun merges on Bun and show errors after the UI closes ([4c2c8de](https://github.com/TiagoJacinto/agent-stack/commit/4c2c8de519e64d8e2819f854f847c7bc6e3742a2))
* keep flag-only runs non-interactive and make no-pnpm checks pass ([c0fb469](https://github.com/TiagoJacinto/agent-stack/commit/c0fb469d5c629a93e9ad5ce683f15914df234b32))
* make control-plane merges ownership-aware ([67ab27d](https://github.com/TiagoJacinto/agent-stack/commit/67ab27d29303d7872a86587882bd0ca7c06fa8fc))
* make empty merges verifiable ([93fc13b](https://github.com/TiagoJacinto/agent-stack/commit/93fc13ba69ef238c6f35983e50c4af41768d6dbc))
* refuse merge package-manager switches before writing ([596e91a](https://github.com/TiagoJacinto/agent-stack/commit/596e91a8438cb02e1e7a43521bf724ca88f4d872))
* resolve the OpenTUI review findings before merge ([37d2ee8](https://github.com/TiagoJacinto/agent-stack/commit/37d2ee8ce082c938a6af2456ca9da90cb036b6ac))
* show resolved features in review ([261af8c](https://github.com/TiagoJacinto/agent-stack/commit/261af8cfbde63431c0232362b424a2574c9a327a))
* stop auto merge from claiming pnpm and name detection sources ([319727b](https://github.com/TiagoJacinto/agent-stack/commit/319727b48a4eef1638bd2e33cbf6115b3a5eba7e))
* stop installing pnpm and keep failed projects in place ([7c992eb](https://github.com/TiagoJacinto/agent-stack/commit/7c992eb7d7c27e05bbc497444b001c62f7fa09c2))
* warn about terminal support and unfreeze merged installs ([67b97f7](https://github.com/TiagoJacinto/agent-stack/commit/67b97f7ee1b162fde02e402b8b4d830d0e93ca6d))


### Tests

* align acceptance scenarios with flags-only non-TTY mode ([5f54fb8](https://github.com/TiagoJacinto/agent-stack/commit/5f54fb8ae872f5193d6ea82fc155c0f541aa9411))
* migrate Bun package manager scenario to flags ([6fb72e3](https://github.com/TiagoJacinto/agent-stack/commit/6fb72e3afc9c05038442486638e69469989188b6))
* migrate feature selection scenarios to flags ([0c6f001](https://github.com/TiagoJacinto/agent-stack/commit/0c6f0016613a439ba88946d686b07c524f8cbd92))
* migrate individual feature selection to flags ([c31b8b2](https://github.com/TiagoJacinto/agent-stack/commit/c31b8b28fb560111f1d8e23b72569238174ac987))
* migrate interactive ratings scenario to flags ([a352750](https://github.com/TiagoJacinto/agent-stack/commit/a3527503dffffbe1412fb545026b75af510fbb2c))
* migrate merge acceptance scenarios to flags ([2fb5c3a](https://github.com/TiagoJacinto/agent-stack/commit/2fb5c3a12fd1b8167e2b22b0003377a66a531d00))
* migrate property testing scenario to flags ([75f6f1e](https://github.com/TiagoJacinto/agent-stack/commit/75f6f1e68fc8f686d987429d52b2ac7567b1faba))
* migrate React scenarios to flags ([893db1e](https://github.com/TiagoJacinto/agent-stack/commit/893db1e05193dc32c2de1a1bb0edff6d2700d4ed))
* migrate target validation to noninteractive flags ([e38170e](https://github.com/TiagoJacinto/agent-stack/commit/e38170ef14f4692eed8953b4a197753f7ed68053))
* migrate unrated project scenario to flags ([7d4c056](https://github.com/TiagoJacinto/agent-stack/commit/7d4c056a73e93388e5ae1a8a8e8b618fa1829963))
* reject piped answers in rating flows ([3a7f204](https://github.com/TiagoJacinto/agent-stack/commit/3a7f204f006a148ce321d38d65908985739a55ff))
* remove obsolete piped ratings helper ([18cb699](https://github.com/TiagoJacinto/agent-stack/commit/18cb699b52e220c87b26fe7d4d291bfdb091e6e2))
* replace compatibility prompt scenarios with noninteractive rejection ([1c97b4b](https://github.com/TiagoJacinto/agent-stack/commit/1c97b4ba4eb629112d95808fa172307f6b0956f2))
* replace piped feature chooser scenario with flags ([2f02c42](https://github.com/TiagoJacinto/agent-stack/commit/2f02c42d06a25a6971852eba3cbd4657f461ce10))

## [2.1.0](https://github.com/TiagoJacinto/agent-stack/compare/create-better-agent-stack-v2.0.0...create-better-agent-stack-v2.1.0) (2026-12-29)


### Features

* add optional project ratings ([42440a7](https://github.com/TiagoJacinto/agent-stack/commit/42440a72c2e638f7da0109138aa8d2c0dd3f70b9))
* add optional project ratings ([10cfbac](https://github.com/TiagoJacinto/agent-stack/commit/10cfbac30200296ad38c34375ddd4afb9015d267))
* add selectable stricter checks ([4bdca6f](https://github.com/TiagoJacinto/agent-stack/commit/4bdca6fbf9a0fd7fc78da82ad734d7057f9c6b11))
* add selectable stricter checks ([6d62ade](https://github.com/TiagoJacinto/agent-stack/commit/6d62adee6bf197e5ba400fc5fbded1a210f8406b))


### Bug Fixes

* add the mutation CI step only when the merged project has the script ([4270795](https://github.com/TiagoJacinto/agent-stack/commit/4270795f44d3d9852c0c2e5c1c1c737ecac3e1e0))
* count only the project folder or src itself as covering the source ([34b3105](https://github.com/TiagoJacinto/agent-stack/commit/34b31055ff206584eff1a880bb7e385f3166576f))
* do not count a path pattern that leaves files out as covering the source ([1d4fe9a](https://github.com/TiagoJacinto/agent-stack/commit/1d4fe9a4aa58316c7f4485b5d20cf68326f56e0d))
* edit existing configs without rewriting their text ([6fed291](https://github.com/TiagoJacinto/agent-stack/commit/6fed2910b90a4183632b03fb85a4ea7c6f5a9c68))
* keep merged one-line Stryker thresholds on one line ([729e910](https://github.com/TiagoJacinto/agent-stack/commit/729e9102ee25254b982e0ffa5e83cfa5ab7cd2e5))
* keep rating records and sections right after preset and CRLF merges ([f529029](https://github.com/TiagoJacinto/agent-stack/commit/f52902968ca045bcd1823ef40b377b925f1abf72))
* keep strict linting passing when anti-slop is added separately ([a38616a](https://github.com/TiagoJacinto/agent-stack/commit/a38616a8f17b29b3415587eaf6e80ab72a1de980))
* keep strict linting passing with Ultracite and edit configs with a parser ([9b3d548](https://github.com/TiagoJacinto/agent-stack/commit/9b3d548b426ef27f3fca9528425709f39927872e))
* leave an unedited CRLF AGENTS.md alone when its text stays the same ([1ef661b](https://github.com/TiagoJacinto/agent-stack/commit/1ef661b864db78bb9717a305f7469a801e9f3b54))
* leave out scripts of features the user removed when merging ([ad66549](https://github.com/TiagoJacinto/agent-stack/commit/ad66549a0fb0dfe5acfd044dbd1fd13096790556))
* let the manifest decide what a merge writes about ratings ([034149c](https://github.com/TiagoJacinto/agent-stack/commit/034149c4875da108e29ac8f2a940a8280791ee28))
* make merged checks run, or name the script that leaves them out ([a5c469d](https://github.com/TiagoJacinto/agent-stack/commit/a5c469d28c2608c9ff4efa62c2fa6d063a698a30))
* make strict checks safe for new and merged projects ([e4d6ffc](https://github.com/TiagoJacinto/agent-stack/commit/e4d6ffcc4af04b784a201b440234e7886ffa0f2a))
* record a check removed by hand as not accepted ([f43562f](https://github.com/TiagoJacinto/agent-stack/commit/f43562fa0f72db2c084e2f8b1e78e783391717ed))
* record suggestions as gone when package.json shows their check was removed ([ecd3f5a](https://github.com/TiagoJacinto/agent-stack/commit/ecd3f5afbb7db50c8f7131a80fd7bc0fba7af7b4))
* record what the CLI set up, not checks removed by hand ([b18aa77](https://github.com/TiagoJacinto/agent-stack/commit/b18aa77c1b232e6fbb6624e0f9c4413fa7dc78df))
* refuse configs with unreadable brackets and keep ESLint export text ([2721e39](https://github.com/TiagoJacinto/agent-stack/commit/2721e39f30d6c256b3fda22af2a87ccab1d6f907))
* report or finish merges that left a check not running ([6b61a88](https://github.com/TiagoJacinto/agent-stack/commit/6b61a88c6c48deaeae7f97c34ed2dd54270d5714))
* trust only options known to be harmless when a kept script runs a check ([0c0b68a](https://github.com/TiagoJacinto/agent-stack/commit/0c0b68a068ea304f90ef31cfdae463d51931e119))
* update rating sections above a new heading and reject unsuggested records ([047983e](https://github.com/TiagoJacinto/agent-stack/commit/047983e9917dd68093efa1c3acfd98351473b8b1))

## [2.0.0](https://github.com/TiagoJacinto/agent-stack/compare/create-better-agent-stack-v1.6.0...create-better-agent-stack-v2.0.0) (2026-10-06)


### ⚠ BREAKING CHANGES

* positional create destinations are replaced by --name or an interactive project-name prompt.

### Features

* add named and non-interactive project creation ([2c7f033](https://github.com/TiagoJacinto/agent-stack/commit/2c7f033de81137ea8c82033e60efbc26ead99076))

## [1.6.0](https://github.com/TiagoJacinto/agent-stack/compare/create-better-agent-stack-v1.5.0...create-better-agent-stack-v1.6.0) (2026-09-10)


### Features

* add Bun package manager support ([#13](https://github.com/TiagoJacinto/agent-stack/issues/13)) ([a7f7817](https://github.com/TiagoJacinto/agent-stack/commit/a7f7817e79a64f18663564a89970bc15e9966e16))
* add interactive feature selection ([8c60191](https://github.com/TiagoJacinto/agent-stack/commit/8c601916b3f630f9b33a0e6025cb511a3ae36999))
* add low preset with mutation testing ([6fbcdd7](https://github.com/TiagoJacinto/agent-stack/commit/6fbcdd7aec98dd742ab28ba284aa56053704467e))
* add minimum agent stack scaffolder ([5f3b284](https://github.com/TiagoJacinto/agent-stack/commit/5f3b284f4e376ed361df264b72ceb1a3459e45de))
* add progressive shipping presets ([c8cf111](https://github.com/TiagoJacinto/agent-stack/commit/c8cf1111fa774a476eb77915122354b0becbb492))
* add semantic project merge ([#7](https://github.com/TiagoJacinto/agent-stack/issues/7)) ([e00b96e](https://github.com/TiagoJacinto/agent-stack/commit/e00b96e2d961098fe6228eff2abcb186809ee351))


### Bug Fixes

* declare npm provenance repository ([08259e3](https://github.com/TiagoJacinto/agent-stack/commit/08259e3ec6beb569c6c1b17a2ba3a487f24b81b0))
* publish under scoped npm package ([e1aa16b](https://github.com/TiagoJacinto/agent-stack/commit/e1aa16bae641f33621f6d5bf9f0a6ffa6609ca8f))
* record initial preset provenance ([ae9310f](https://github.com/TiagoJacinto/agent-stack/commit/ae9310fee115f9998be4f16da54eccd96df63578))
* reject non-empty targets before prompts ([97844c7](https://github.com/TiagoJacinto/agent-stack/commit/97844c767c2ffe39d02e5fed2c78e5a250088456))
* remove duplicated progress feature state ([45c26e1](https://github.com/TiagoJacinto/agent-stack/commit/45c26e17503f807764fe8a9d592265adcf5265de))
* remove duplicated progress feature state ([1183621](https://github.com/TiagoJacinto/agent-stack/commit/11836213578a43f857284e9c7b92e2d1d38946d9))

## [1.5.0](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.4.2...create-agent-stack-v1.5.0) (2026-09-08)


### Features

* add Bun package manager support ([#13](https://github.com/TiagoJacinto/agent-stack/issues/13)) ([a7f7817](https://github.com/TiagoJacinto/agent-stack/commit/a7f7817e79a64f18663564a89970bc15e9966e16))

## [1.4.2](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.4.1...create-agent-stack-v1.4.2) (2026-09-08)

### Bug Fixes

* record initial preset provenance ([ae9310f](https://github.com/TiagoJacinto/agent-stack/commit/ae9310fee115f9998be4f16da54eccd96df63578))

## [1.4.1](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.4.0...create-agent-stack-v1.4.1) (2026-09-08)

### Bug Fixes

* remove duplicated progress feature state ([45c26e1](https://github.com/TiagoJacinto/agent-stack/commit/45c26e17503f807764fe8a9d592265adcf5265de))
* remove duplicated progress feature state ([1183621](https://github.com/TiagoJacinto/agent-stack/commit/11836213578a43f857284e9c7b92e2d1d38946d9))

## [1.4.0](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.3.0...create-agent-stack-v1.4.0) (2026-09-08)

### Features

* add progressive shipping presets ([c8cf111](https://github.com/TiagoJacinto/agent-stack/commit/c8cf1111fa774a476eb77915122354b0becbb492))

## [1.3.0](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.2.0...create-agent-stack-v1.3.0) (2026-09-07)

### Features

* add semantic project merge ([#7](https://github.com/TiagoJacinto/agent-stack/issues/7)) ([e00b96e](https://github.com/TiagoJacinto/agent-stack/commit/e00b96e2d961098fe6228eff2abcb186809ee351))

## [1.2.0](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.1.1...create-agent-stack-v1.2.0) (2026-09-01)

### Features

* add low preset with mutation testing ([6fbcdd7](https://github.com/TiagoJacinto/agent-stack/commit/6fbcdd7aec98dd742ab28ba284aa56053704467e))

## [1.1.1](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.1.0...create-agent-stack-v1.1.1) (2026-08-31)

### Bug Fixes

* reject non-empty targets before prompts ([97844c7](https://github.com/TiagoJacinto/agent-stack/commit/97844c767c2ffe39d02e5fed2c78e5a250088456))

## [1.1.0](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.0.2...create-agent-stack-v1.1.0) (2026-08-31)

### Features

* add interactive feature selection ([8c60191](https://github.com/TiagoJacinto/agent-stack/commit/8c601916b3f630f9b33a0e6025cb511a3ae36999))

## [1.0.2](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.0.1...create-agent-stack-v1.0.2) (2026-08-31)

### Bug Fixes

* declare npm provenance repository ([08259e3](https://github.com/TiagoJacinto/agent-stack/commit/08259e3ec6beb569c6c1b17a2ba3a487f24b81b0))

## [1.0.1](https://github.com/TiagoJacinto/agent-stack/compare/create-agent-stack-v1.0.0...create-agent-stack-v1.0.1) (2026-08-31)

### Bug Fixes

* publish under scoped npm package ([e1aa16b](https://github.com/TiagoJacinto/agent-stack/commit/e1aa16bae641f33621f6d5bf9f0a6ffa6609ca8f))

## 1.0.0 (2026-08-31)

### Features

* add minimum agent stack scaffolder ([5f3b284](https://github.com/TiagoJacinto/agent-stack/commit/5f3b284f4e376ed361df264b72ceb1a3459e45de))
