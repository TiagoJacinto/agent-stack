# Changelog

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
