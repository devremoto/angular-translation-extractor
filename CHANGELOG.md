# Change Log

All notable changes to the "angular-template-mover" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

### Added

- Generated `tg-language-resolver.ts`: the app starts in the browser's language (`navigator.languages`, matched by language, so `pt` gives `pt-BR`), overridden by `?lang=` in the URL (full or short tag, invalid values ignored, remembered for the visit), overridden by the visitor's pick in the selector. Safe under SSR/prerender, where it returns the default language.
- The generated `tg-language-selector` (both the signal and the legacy variant) uses it, and reads/writes sessionStorage through guarded helpers, so it no longer throws on the server.
- The generated `translate/readme.md` explains the order and shows an app initializer that loads the starting language before the first render.
- Unit tests (`npm run test:unit`) that run the generated code in a sandboxed browser tab / server.

### Fixed

- Angular 17+ projects get the signal / `@if` selector again: the version check matched a literal `d` instead of a digit, so every project got the legacy variant.

- Initial release