# Forma design system

This document is the visual and interaction standard for every Forma screen. New features use these tokens, components and patterns. They do not introduce a parallel style. A change to the system updates this file, the tokens and the affected components together.

The system meets SRS §4.2 and NFR-07. It provides one design system, two themes, keyboard access, visible focus, accessible status messages and explicit workspace context.

## Principles

1. **Calm, neutral interface.** About 95% of every screen is neutral surfaces and ink. One blue accent marks interaction: the primary action, links, focus and selection. Content supplies the remaining colour: project colours, status and charts.
2. **Density with air.** Text is 14px by default and controls are 36px tall. Spacing follows a 4px grid. The layouts take cues from Linear, Stripe and Vercel. Avoid decoration that does not carry information.
3. **One way to do each thing.** The system has one card, one primary button per view, one row pattern, one dialog and one badge shape. Reuse them before adding anything new.
4. **Native first.** Every native element has a finished default style in `base.css`: input, select, textarea, table, fieldset and details. Markup without a class still looks right.
5. **Accessible by construction.** Text meets 4.5:1 contrast in both themes and focus is always visible. Motion respects `prefers-reduced-motion`. Colour never carries meaning alone.

## Files and cascade layers

Styles live in `apps/web/app/styles/`. `apps/web/app/global.css` imports them and fixes their precedence with cascade layers. Later layers win regardless of selector specificity.

| Layer        | File             | Contains                                                                                                                          |
| ------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `tokens`     | `tokens.css`     | Custom properties for colour, type, spacing, radius, size, motion and elevation, with light and dark values                       |
| `base`       | `base.css`       | Reset and element defaults: typography, links, focus, form controls, tables, fieldsets, disclosure and progress                   |
| `components` | `components.css` | Reusable components: buttons, toolbar, segmented control, tabs, card, lists and rows, badges, feedback, dialog, metrics and chart |
| `layout`     | `layout.css`     | Application shell: sidebar, topbar, content column, page header, drawer and entry screen                                          |
| `features`   | `features.css`   | Feature arrangements built from components: overview, tasks, agenda, notes, files, expenses, administration and detail panels     |
| `utilities`  | `utilities.css`  | `.visually-hidden`, `.spin`, keyframes and the reduced-motion override                                                            |

Rules for adding CSS:

- Reference tokens only. Raw hex values, pixel spacing outside the scale and new shadows are not allowed in component or feature CSS. If a value is missing, add a token to both themes and document it here.
- Put a reusable pattern in `components.css` and record it in the catalogue below. Put a layout specific to one screen in `features.css` and group it under that feature's heading.
- Keep selectors shallow. Use `:where()` for broad defaults so features can override them cheaply.
- Do not use `!important`. The reduced-motion override is the only exception.

If the repository later adopts the `packages/ui` layout from ARCHITECTURE.md, move these files there unchanged.

## Tokens

### Colour roles

Use roles, never raw values. Each role has a light and a dark value in `tokens.css`. All text roles were checked against every surface they appear on.

| Role                        | Light                 | Dark                  | Use                                                              |
| --------------------------- | --------------------- | --------------------- | ---------------------------------------------------------------- |
| `--color-canvas`            | `#f7f7f8`             | `#0c0c0e`             | Page background, topbar and sidebar                              |
| `--color-surface`           | `#ffffff`             | `#141417`             | Cards, dialogs, inputs and Kanban cards                          |
| `--color-surface-subtle`    | `#f4f4f5`             | `#1a1a1e`             | Recessed areas: board columns, stat boxes, calendar headers      |
| `--color-surface-hover`     | `#efeff1`             | `#202025`             | Hover on rows, navigation and ghost buttons                      |
| `--color-surface-active`    | `#e9e9ec`             | `#27272d`             | Current navigation item, neutral badge, progress track           |
| `--color-border`            | `#e4e4e7`             | `#27272c`             | Hairlines, card borders and dividers                             |
| `--color-border-strong`     | `#d4d4d8`             | `#33333a`             | Secondary button border and hover borders                        |
| `--color-border-input`      | `#c9c9d0`             | `#3a3a42`             | Form control borders                                             |
| `--color-text`              | `#18181b`             | `#ededf0`             | Primary text, 16:1 or more                                       |
| `--color-text-secondary`    | `#52525b`             | `#b4b4bd`             | Descriptions and secondary labels, 6.3:1 or more                 |
| `--color-text-muted`        | `#686871`             | `#8f8f99`             | Meta text, captions, axis labels and placeholders, 4.5:1 or more |
| `--color-accent`            | `#2462d8`             | `#2462d8`             | Primary button fill, selection fill and today marker             |
| `--color-accent-text`       | `#1f5fd1`             | `#7aa7ff`             | Links and accent text                                            |
| `--color-accent-soft`       | `#eaf1fd`             | `#14203a`             | Selected calendar day, pressed toggles and the current date tile |
| `--color-focus`             | `#2462d8`             | `#7aa7ff`             | Focus ring                                                       |
| `--color-success` / `-soft` | `#157a3a` / `#e7f5ec` | `#4ccf7e` / `#12261a` | Completed state                                                  |
| `--color-warning` / `-soft` | `#975a07` / `#fcf1dc` | `#f0b54a` / `#2a2010` | Medium priority, in-progress stage and capacity warnings         |
| `--color-danger` / `-soft`  | `#c0262d` / `#fdecec` | `#ff7a75` / `#2c1416` | Errors and high priority                                         |
| `--color-danger-fill`       | `#c0262d`             | `#c0262d`             | Destructive confirmation button and urgent badge                 |
| `--color-on-fill`           | `#ffffff`             | `#ffffff`             | Text and icons on accent and danger fills                        |

Violet and lavender are not interface colours. `violet` survives only as a user-selectable **category** colour for projects and avatars. Its tokens are `--cat-violet`, `--cat-blue`, `--cat-teal` and `--cat-amber`, each with `-soft` and `-ink` variants. Category colours identify user data and never indicate state.

### Data visualization

Charts use the validated categorical order: `--color-series-1` (blue) then `--color-series-2` (orange). Both pass the CVD, normal-vision and 3:1 contrast checks in both themes. Add a series only from the same validated palette and in its fixed order. Re-run the validator first. Gridlines use `--color-grid` and the baseline uses `--color-axis`. Labels and values use text roles, never series colours. Any chart with two or more series needs a legend.

### Typography

Inter Variable, loaded with `@fontsource-variable/inter`. Use sentence case everywhere. Do not use uppercase text with letter-spacing.

| Token         | Size / line | Use                                                                              |
| ------------- | ----------- | -------------------------------------------------------------------------------- |
| `--text-xs`   | 12 / 16     | Badges, table headers, axis labels and keyboard hints. This is the minimum size. |
| `--text-sm`   | 13 / 18     | Labels, meta text, captions, secondary buttons in dense rows and `small`         |
| `--text-base` | 14 / 20     | Body text, controls, rows and navigation                                         |
| `--text-md`   | 15 / 22     | Card and dialog titles (`h2`)                                                    |
| `--text-lg`   | 18 / 26     | Totals inside panels                                                             |
| `--text-xl`   | 24 / 30     | Page title (`h1`), 22px on phones                                                |
| `--text-2xl`  | 28 / 34     | Stat-tile values and the chart headline                                          |

Use weights 400, 500 and 600 only. Headings use negative tracking: `--tracking-tight` and `--tracking-tighter`. Use `font-variant-numeric: tabular-nums` only for numbers that must align vertically, such as tables, axis labels and dates. Keep proportional figures in stat values.

### Spacing, radius and sizes

- **Spacing** (`--space-*`): 2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48 and 64px. The defaults are a 16px gap between card children, a 24px gap between page sections, 20px card padding (16px on phones) and 24px dialog padding (16px on phones).
- **Radius**: `--radius-xs` 4px for chips and small badges, `--radius-sm` 6px for buttons, inputs and navigation items, `--radius-md` 8px for panels, Kanban cards and stat boxes, `--radius-lg` 12px for cards and dialogs, and `--radius-full` for pills, dots and avatars.
- **Control heights**: `--control-h-sm` 28px for dense rows, `--control-h` 36px by default and `--control-h-lg` 40px for search. On coarse pointers `--control-h`, `--icon-btn` and `--nav-item-h` grow to 40px.
- **Shell**: `--sidebar-w` 248px (224px below 1100px), `--topbar-h` 56px, `--content-max` 1360px and `--page-gutter` 32px (16px on phones).

### Elevation

`--shadow-xs` for resting cards, buttons and inputs (the primary button adds `--highlight-inset`), `--shadow-sm` for hover on interactive cards, `--shadow-md` for floating elements, and `--shadow-lg` for dialogs and the mobile drawer. In dark mode, shadows are mostly replaced by surface steps and borders. Never stack more than one shadow token.

### Motion

| Token          | Value                       | Use                               |
| -------------- | --------------------------- | --------------------------------- |
| `--dur-press`  | 90ms                        | Button press scale (0.98)         |
| `--dur-fast`   | 120ms                       | Hover colour changes              |
| `--dur-base`   | 150ms                       | Button and card transitions       |
| `--dur-slow`   | 220ms                       | Dialog, sheet and drawer entrance |
| `--ease-out`   | `cubic-bezier(.2,.8,.2,1)`  | Every UI transition               |
| `--ease-enter` | `cubic-bezier(.22,1,.36,1)` | Entrances                         |

Motion uses transform and colour only. Panel entrances never animate opacity, because translucent text fails contrast checks mid-animation. The backdrop carries the fade. Nothing animates on scroll. Under `prefers-reduced-motion: reduce`, every animation and transition resolves instantly.

### Breakpoints

| Width    | Behaviour                                                                                                                                                               |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| > 1200px | Agenda shows the month grid and the selected-day panel side by side                                                                                                     |
| ≤ 1100px | Compact sidebar (224px) and narrower search                                                                                                                             |
| ≤ 1024px | Overview grid becomes one column                                                                                                                                        |
| ≤ 840px  | Sidebar becomes an off-canvas drawer with a scrim, and the menu button appears                                                                                          |
| ≤ 640px  | Phone: 16px gutters, icon-only search, header actions in two columns, dialogs as bottom sheets, stacked Kanban, compact calendar cells with counts, single-column forms |

Verify every screen at 1440, 1024, 768 and 390px wide. The document must never scroll horizontally.

## Theming

The `data-theme` attribute on `<html>` (`light` or `dark`) selects the token set. An inline script in `layout.tsx` applies the stored preference before first paint, falling back to the OS setting so the page never flashes the wrong theme. The dashboard keeps the attribute in sync when the user toggles the theme. Every new token needs a value in both themes, and its contrast must be checked against the surfaces it sits on.

## Application shell

```
.shell
├── aside.sidebar         brand · workspace switcher · primary nav · projects · admin/security/theme · profile
└── .surface
    ├── header.topbar     crumb (workspace › page) · search trigger (⌘K) · notifications
    └── main.content      .page-heading → page content
```

- **Skip link:** `.skip-link` ("Vai al contenuto") is the first focus stop. It targets `main#main-content`.
- **Workspace context is always visible:** the sidebar switcher and the topbar crumb. On phones, the crumb keeps the workspace name and the `h1` names the page.
- **Page heading:** an optional `.dayline`, an `h1`, a one-sentence description (`p`) and `.heading-actions`. The heading has at most one `.primary` action. Other actions are `.secondary`.
- **Navigation items** are buttons with `aria-current="page"` on the current page. Icons are 16px Lucide icons in `--color-text-muted`.

## Component catalogue

Class names are the API. Each component below lists its markup contract.

### Buttons

| Class        | Use                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `.primary`   | The single main action of a view or form.                                                                                   |
| `.secondary` | Every other action. `aria-pressed="true"` renders a selected toggle, and `aria-expanded="true"` renders an open disclosure. |
| `.danger`    | Confirms an irreversible action: revoke, suspend, deactivate or cancel. Always pair it with a `.secondary` cancel.          |
| `.text-btn`  | Inline navigation inside a card header, such as "Tutti →".                                                                  |
| `.icon-btn`  | Icon-only action, 32px square (40px on touch). Requires `aria-label`.                                                       |

Lucide icons inside buttons are 16px and decorative (`aria-hidden="true"`). The button label is a verb with an object ("Nuova attività", "Salva cartella"). An unclassed `<button>` inside an alert or status message renders as an underlined inline action.

### Toolbar, segmented control and tabs

- `.toolbar` is a wrapping row of related controls.
- `.task-modes` is a segmented control: a `role="group"` with an `aria-label`, containing buttons with `aria-pressed`. Use it to switch views (list, table, Kanban) or sections. It scrolls horizontally when space runs out.
- `.tabs` uses an underline indicator and `aria-pressed` buttons to switch the dataset inside a card. As the first child of a card, it bleeds to the card edges.

### Card

```html
<section class="card" aria-label="…">
  <header class="card-header">
    <h2><Icon aria-hidden="true" />Titolo</h2>
    <button class="text-btn">Tutti <ArrowRight /></button>
  </header>
  …content…
</section>
```

A card stacks its children with a 16px gap. Buttons that are direct children keep their intrinsic width. Unclassed `section`, `form` and `ul`/`ol` elements inside cards and dialogs get the stack and row treatments automatically. Cards are not nested. Put a `.list` or a table inside a card instead.

### Lists and rows

```html
<div class="list">
  <!-- or <ul class="list"> with <li> children -->
  <button class="agenda-row">
    <span class="row-body"><strong>Titolo</strong><small>Meta</small></span>
    <ChevronRight />
  </button>
</div>
```

- `.list` bleeds to the container edges through `--pad-x`, so dividers and hover fill the card width.
- Rows:
  - `.task-row`: an actionable item with `.check`, `.row-body`, `.task-note-button` and `.priority`.
  - `.agenda-row`: a navigating row, as a button or a link.
  - `.project-row`: `.project-icon`, `.row-body`, `.progress` and a chevron.
  - `.event-notice` and `.project-team-row`: compound rows that add trailing actions.
- `.row-body strong` is the 14px title and `small` is 13px meta text. Both truncate to one line.
- `.date-tile` shows a compact date, and `.current` marks today.

### Badges and category markers

- `.priority` plus its value (`Urgente`, `Alta`, `Media` or `Bassa`) renders a 22px pill. Urgente is a solid danger fill, Alta danger-soft, Media warning-soft and Bassa neutral.
- `.dot` with a category class (`violet`, `blue`, `teal` or `amber`) is an 8px identity marker. Pair it with the entity name.
- `.avatar[data-color]` and `.project-icon.<color>` use the soft background and ink pair of the category.
- Workflow stages on the board: backlog is muted, todo secondary, in progress warning, in review accent and done success. The stage name is always printed.

### Stat tiles and charts

- `.dashboard-metrics` holds `.metric-group` elements (`role="group"` with a visible `h2`). Each group has a `.metrics` grid of `.metric` buttons. A tile shows a label with a neutral icon, a 28px value, a 13px detail and an optional `.metric-warning`. The accessible name of a tile starts with its label.
- The activity card (`ActivityPanel`) holds a grouped column chart: `.chart > .axis + .bars > .column > i`. Bars are at most 14px wide, with a 2px gap and 4px rounded data ends. Each column carries a `title` and the chart carries a `role="img"` summary. A legend is required.

### Forms

- Wrap every field in a `<label>` with visible text. The control stretches to the label width, and placeholders never replace labels.
- A label that wraps a checkbox or radio lays out as a row automatically.
- `.form-pair` places two related fields side by side and collapses to one column on phones.
- `fieldset` with a `legend` groups related controls. Inside a fieldset, buttons share a row and every other child takes a full line. This suits confirmation panels.
- Mark validation errors with `aria-invalid="true"` on the control and place the message in a `role="alert"` element next to the form.
- Selects use the token chevron. Date and time fields keep the native picker.

### Tables

Tables are styled by default. They show muted 12px column headers, 13px cells, hairline row dividers and tabular figures. A `<caption>` or `aria-label` names each table. Wide data tables sit in a focusable `role="region"` scroll container (see `.task-table-scroll`). Numeric columns align to the end.

### Dialogs

All modal content uses the native `<dialog>` through `Overlay` in `page.tsx` or the same `.dialog-inner` structure:

```html
<dialog class="dialog-wide" aria-label="Titolo">
  <div class="dialog-inner">
    <header>
      <h2>Titolo</h2>
      <button class="icon-btn" aria-label="Chiudi">…</button>
    </header>
    …content…
    <footer>…secondary… …primary…</footer>
  </div>
</dialog>
```

- The default width is 560px. Pass `wide` to `Overlay`, or add `.dialog-wide`, for an 840px panel. Use it for tables, editors and multi-section panels.
- The header stays visible while the body scrolls. On phones, the dialog becomes a bottom sheet.
- To focus a field when the dialog opens, add `data-autofocus` next to `autoFocus`. `Overlay` restores focus to it after `showModal()`.

### Feedback

| Pattern                  | Markup                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Error                    | `<p role="alert">` or `.error`: a danger-soft callout. It can contain an inline retry `<button>`.                      |
| Status                   | `<p role="status">`: 13px secondary text for loading, save confirmations and counts.                                   |
| Empty state              | `<p class="empty">`: a centred muted message. It is vertically centred when it is the only item in a `.list`.          |
| Destructive confirmation | A `fieldset` with a `legend` question, a consequence `p`, a `.danger` confirm button and a `.secondary` cancel button. |

## Accessibility checklist

- Every control has a visible label or an `aria-label`. Icon-only buttons always have one.
- Focus shows a 2px `--color-focus` ring with a 2px offset (inset on full-bleed rows). Never remove it without an equivalent replacement.
- Text contrast is at least 4.5:1, and UI marks and chart series at least 3:1, in **both** themes.
- Status and priority always include text, so colour is never the only signal.
- Headings step down one level at a time. The page has one `h1`, sections and cards use `h2`, and subsections use `h3`.
- Targets are at least 24×24px, and 40px on coarse pointers.
- Status updates use `role="status"` and errors use `role="alert"`.

## Writing

The interface is Italian. Write in plain sentence case. Headings name the thing ("Prossimi eventi"). Button labels are a verb with an object. Empty states say what is missing and, where useful, the next step. Do not expose technical identifiers unless the user needs them (SRS §4.2).

## Definition of done for interface work

1. The work uses existing tokens and components, and any new pattern is added to this document.
2. Light and dark themes are both checked at 1440, 1024, 768 and 390px with Playwright CLI.
3. No horizontal page scroll appears at 390px.
4. `pnpm test:browser` passes, including its axe WCAG 2.2 AA checks.
5. `pnpm lint` and `pnpm typecheck` pass, and Prettier is clean on changed files.
