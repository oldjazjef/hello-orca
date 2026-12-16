# Translations

The repository (code, comments, docs, server messages, agent prompts) is English. The client apps speak **English and
German**; English is the source language. Every new or changed text in a client needs both languages in the same PR.

| App | Files | Check |
|---|---|---|
| Web (Angular) | `apps/web/src/app/i18n/messages/en/<area>.ts` and `…/de/<area>.ts` | compiler + `i18n.spec.ts` |
| Desktop (Electron) | `apps/desktop/src/i18n/en.ts` and `de.ts` | compiler + `test/i18n.test.ts` |
| Mobile (Flutter) | `apps/mobile/lib/l10n/app_en.arb` and `app_de.arb` | `flutter gen-l10n` + `test/l10n/arb_files_test.dart` |

## Web

- One file per area (`shell`, `auth`, `workspace`, `chat`, …) in `en/` and the same file in `de/`. English is written
  `as const`; the German file is typed `Messages["<area>"]`, so TypeScript reports a missing key and an unknown key.
- Use `t()` from `apps/web/src/app/i18n/i18n.ts`, in templates through `protected readonly t = t;`:
  `{{ t("shell.userMenu.signOut") }}`, `[label]="t('shell.userMenu.label')"`. Keys are checked at compile time.
- Placeholders are `{name}`; `t()` requires exactly the parameters the English text names:
  `t("shell.userMenu.signedInAs", { email })`. Both languages must use the same placeholders (tested).
- Dates and numbers: `formatDate`, `formatTime`, `formatDateTime`, `formatNumber` from the same file. Never hard-code a
  locale such as `"de-CH"`.
- `t()` reads the language signal, so templates and `computed` values switch immediately when the language changes.
- The language comes from the user menu (stored in `localStorage` as `orca.locale`); without a choice the browser
  language decides (German for `de-*`, else English).

## Fixing or adding a translation

1. Change or add the text in the English file of the area, then the same key in the German file.
2. Run the checks: `pnpm --filter @orca/web typecheck` and `pnpm --filter @orca/web test`
   (desktop: `pnpm --filter @orca/desktop test`; mobile: `cd apps/mobile && flutter test`).

## Adding a language

Web: add a folder `messages/<code>/` typed like `de`, extend `Locale`, `LOCALES`, `LOCALE_NAMES` and the format locale
in `i18n.ts`. Desktop: add `<code>.ts` typed `Messages` and extend the language resolution. Mobile: add
`app_<code>.arb`; Flutter picks it up.
