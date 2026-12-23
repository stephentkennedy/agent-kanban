# Design language

How to make another project look like it came from the same workshop as this one. The board ([`web/`](../web)) is the
reference: this guide describes what it ships, and every value here comes from [`web/tokens.css`](../web/tokens.css).

- **Visual reference:** [Steph Kennedy design language](https://claude.ai/artifact/XbLBaoTmKG7ETgcaGFPQSF), with live components and both themes.
- **Where the reasoning is:** [the approved proposal](https://claude.ai/artifact/DYoCSJ1vVvh63mTc33MZYS).

Contents: [Licence](#licence) · [Principles](#principles) · [Colour](#colour) · [Type](#type) ·
[Spacing, radii and shadows](#spacing-radii-and-shadows) · [Components](#components) · [Logo](#logo) ·
[Adopting it](#adopting-it) · [All tokens](#all-tokens)

## Licence

**The logo is not free to use. The rest is.**

| What | Licence | You may |
| --- | --- | --- |
| The logo files (`logo.svg`, `logo-mark.svg`, `logo-mono.svg`, `logo-mark-mono.svg`) and the stephkennedy.dev branding | None. All rights reserved, Steph Kennedy | Nothing without permission. They are for Steph's own projects. A fork swaps in its own logo. |
| `tokens.css` and the component CSS | [MIT](../LICENSE) | Copy, change and ship them, keeping the copyright notice |
| This guide and its images, apart from the logo shown in them | [CC BY 4.0](../LICENSE-docs) | Share and adapt them, crediting Steph Kennedy with a link to the repo or stephkennedy.dev |

The palette comes from the logo, and the MIT licence on `tokens.css` covers the colour values. What is reserved is the
mark, and presenting your work as Steph's.

## Principles

The look is skeuomorphic, with a mid-to-late-2000s feel, on modern foundations: crisp system type, clean spacing, AA
contrast, and CSS gradients and shadows with no bitmap textures.

![Raised sheet, recessed well, raised and pressed buttons, a groove and embossed text, by day and by night](images/design-language/materials.png)

1. **Two materials.** By day, aluminium and paper: cool greys and near-white sheets. By night, graphite tinted towards navy. The top bar is navy enamel in both.
2. **Light comes from above.** A raised thing has a lit top edge (`--hl`) and a shadow below. A recessed thing has a shadow inside its top edge and a lit lower lip. Nothing is lit from the side.
3. **Depth means something.** Raised: you can press it, or it is a sheet you can pick up. Recessed: you type in it, or it holds other things. Flat: it is only text. If depth would say none of these, leave it out.
4. **A press goes in.** Buttons invert their gradient and swap the drop shadow for an inner one. What is chosen stays pressed.
5. **Text is printed into the surface.** Headings and button labels are embossed (`--emboss`). White text on a coloured key is engraved (`--engrave`). Body text has no shadow.
6. **Grooves divide a group.** Controls that belong together share one recessed track, with a 2px groove (`--groove`) between them.
7. **Colour has a job.** Green acts, navy selects, leaf highlights. Amber and red are for things that need attention.

Avoid:

- textures and pictures of materials: linen, leather, wood, brushed-metal bitmaps, stitching, screws
- gloss on large areas; only small coloured keys, meters and LEDs shine
- a sheet on a sheet on a sheet: raise once, then use wells and rules
- shadows as decoration, coloured glows on anything but a light, and shadows that are not one of the tokens
- more than one green button in a view

## Colour

![The three logo colours, then the main tokens by day and by night](images/design-language/palette.png)

The logo has five colours. Three became brand tokens; black and white are used only as light and shade.

| Logo colour | Value | Token | Becomes |
| --- | --- | --- | --- |
| Navy, the disc | `#1d3661` | `--brand-navy` | The top bar. By day: `--heading`, `--select`, `--focus`. By night: lightened for `--focus` and `--busy`, deepened into every surface |
| Green, the K | `#007d00` | `--brand-green` | `--accent`, in both themes. By day, darkened to `#006b00` for text (`--accent-text`, `--ok`) |
| Leaf, the D&D | `#a7cf8d` | `--brand-leaf` | By night and in the top bar: `--accent-text`. By night: `--ok`, `--leaf-line`, `--sel-ring`. By day, darkened for `--leaf-line` and `--sel-ring` |
| Black, the outlines | `#000000` | `--shade` | Shadows, at an alpha |
| White, the rim | `#ffffff` | `--glint` | Highlights, at an alpha, and text on coloured keys |

**How the themes derive.** The neutrals are greys pulled towards navy, never pure grey. By night they run from
`--well` (`#0b111d`) up through `--bg` and `--surface` to `--btn-hi` (`#2c3852`): the nearer to you, the lighter. By
day the wells are darkest (`#d9e0ea`) and the sheets nearly white (`#fcfdfe`). The day's shadows are navy at an
alpha (`rgb(20 33 58 / …)`); the night's are black.

**The top bar** has the class `chrome`, which re-points the same token names at navy values. A button inside it is the
same button. Use `chrome` for one bar per page, and don't nest popovers in it.

**Amber and red** are not in the logo. Amber means a warning, a limit reached, or an agent sitting idle. Red means an
error, a limit passed, a destructive action, or an agent that needs a person. Never use either for decoration, for a
brand accent, or for the primary button. The board has three uses outside that rule, all in data: the progress bar on a
card is amber until it is complete, the priority stripe uses both colours, and so do the task-type labels (red for a
bug, amber for an idea). Don't add more. Always pair a state colour with a word, a number or an icon.

### Contrast

Text passes WCAG AA (4.5 : 1), and so do the glossy keys at the lightest stop of their gradient. Field borders and focus
rings pass 3 : 1. Figures are computed from the tokens, rounded down.

| Pair | Tokens | Light | Dark | Top bar |
| --- | --- | --- | --- | --- |
| Body text on the page | `--text` on `--bg` | 12.8 | 15.3 | 18.0 |
| Body text on a sheet | `--text` on `--surface` | 14.9 | 13.1 | 10.3 |
| Secondary text on a sheet | `--muted` on `--surface` | 6.3 | 6.8 | 6.9 |
| Secondary text in a well | `--muted` on `--well` | 5.1 | 8.3 | 9.5 |
| Heading on a sheet | `--heading` on `--surface` | 11.1 | 10.5 | 10.3 |
| Button label, lightest stop | `--text` on `--btn-hi` | 16.0 | 9.9 | 7.1 |
| Primary button, lightest stop | `--accent-ink` on `--accent-hi` | 4.7 | 4.7 | 4.7 |
| Alarm key, lightest stop | `--alarm-ink` on `--alarm-hi` | 4.5 | 4.5 | 4.5 |
| Chosen segment, lightest stop | `--select-ink` on `--select-hi` | 8.6 | 6.6 | 14.6 |
| Accent text on a sheet | `--accent-text` on `--surface` | 6.3 | 8.8 | 5.8 |
| Ok text on a sheet | `--ok` on `--surface` | 6.3 | 8.8 | 5.8 |
| Warning text on its tint | `--warn` on `--warn-tint` | 5.2 | 7.0 | 7.9 |
| Danger text on its tint | `--danger` on `--waiting-tint` | 5.0 | 6.0 | 6.7 |
| Danger label on a button | `--danger` on `--btn-hi`, `--btn-lo` | 5.3 | 5.1 | 3.5 |
| Field border on the field (3 : 1) | `--field-edge` on `--field` | 3.3 | 3.9 | 4.0 |
| Focus ring on a sheet (3 : 1) | `--focus` on `--surface` | 11.1 | 7.0 | 5.8 |

Four limits to know:

- **Red text on a button in the top bar fails** (3.5 : 1 on `--btn-hi`). Put destructive actions elsewhere, or use the red key.
- `--alarm-hi` passes with 0.02 to spare. Don't lighten it.
- By night, a button's border is close to the surface behind it. That is deliberate, since the label carries the meaning. A button with no label needs an icon that passes 3 : 1.
- Leaf on white is 1.8 : 1. By day it is a tint or a strip, never text.

## Type

System fonts, so nothing loads and text looks native. `--font` for everything, `--mono` for code, keys, paths and terminals.

| Token | Value | At 16px | Use |
| --- | --- | --- | --- |
| `--fs-xs` | `0.6875rem` | 11px | Bubbles, tile labels, chart text. |
| `--fs-sm` | `0.75rem` | 12px | Hints, table headings, card footers. |
| `--fs-md` | `0.8125rem` | 13px | Segments, table text, column headings. |
| `--fs-base` | `0.875rem` | 14px | Body, buttons, inputs. |
| `--fs-lg` | `1rem` | 16px | Section headings, the name in the top bar. |
| `--fs-xl` | `1.25rem` | 20px | A record’s title, large percentages. |
| `--fs-2xl` | `1.625rem` | 26px | Figures on tiles. |

- `--font`: `system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`
- `--mono`: `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`

- Body text is `--fs-base` with a line height of 1.45. Set it on `body`: `font: var(--fs-base)/1.45 var(--font)`.
- Weights: 400 body, 500 button labels and card titles, 600 the chosen segment, 650 headings and badges, 700 small capitals and counts.
- Small capitals (`text-transform: uppercase; letter-spacing: 0.06em`) are for column headings, tile labels and type labels only, at `--fs-xs` or `--fs-md`.
- Numbers that change or line up use `font-variant-numeric: tabular-nums`.
- Sentence case everywhere else.

## Spacing, radii and shadows

**Spacing has no tokens.** The board writes it in `rem`, mostly in steps of 0.05. These are the values to reach for, and what the board uses them for:

| Value | At 16px | Use |
| --- | --- | --- |
| `2px` | 2px | Padding and gap inside a segmented track; the groove |
| `0.3rem` | 4.8px | Button and input padding, top and bottom |
| `0.35rem` | 5.6px | Gaps inside a card |
| `0.5rem` | 8px | The default gap between controls; bubble and input side padding |
| `0.55rem` | 8.8px | Gap between cards; between the mark and the name |
| `0.75rem` | 12px | Button side padding, popover padding, gap between tiles |
| `0.875rem` | 14px | Gap between columns |
| `1rem` | 16px | Page and panel padding, gap between panels |

**Radii** shrink with the thing they round. A child's radius is never larger than its parent's.

| Token | Value | Use |
| --- | --- | --- |
| `--radius` | `10px` | Panels: columns, tiles, popovers, dialogs. |
| `--radius-md` | `8px` | Cards, wells, toasts, segmented tracks. |
| `--radius-control` | `6px` | Buttons, inputs, segments, keycaps. |
| `--radius-sm` | `4px` | Inline code, small toggles. |
| `--radius-xs` | `2px` | Swatches, thin bars. |
| `--radius-pill` | `999px` | Bubbles, meters. |

**Shadows** come in three heights. Pair each with the lit edge: `box-shadow: inset 0 1px 0 var(--hl), var(--sh-2)`.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--sh-1` | `0 1px 1px rgb(20 33 58 / 0.14)` | `0 1px 1px rgb(0 0 0 / 0.5)` | Low: buttons, keycaps, banners. |
| `--sh-2` | `0 1px 2px rgb(20 33 58 / 0.12), 0 4px 10px -4px rgb(20 33 58 / 0.18)` | `0 1px 2px rgb(0 0 0 / 0.5), 0 6px 14px -6px rgb(0 0 0 / 0.65)` | Middle: cards, tiles, trays, the top bar. |
| `--sh-3` | `0 2px 4px rgb(20 33 58 / 0.1), 0 14px 32px -8px rgb(20 33 58 / 0.32)` | `0 2px 6px rgb(0 0 0 / 0.5), 0 18px 40px -10px rgb(0 0 0 / 0.75)` | High: popovers, dialogs, toasts, a hovered card. |

The rest of the shadow tokens (`--inset`, `--press`, `--gloss`, …) are in [All tokens](#all-tokens).

## Components

The class names are the board's, from [`web/style.css`](../web/style.css) unless noted. Every focusable thing shows the
same ring: `2px solid var(--focus)`, offset 2px.

### Button

![Buttons at rest, hovered, pressed, focused, disabled and dangerous; primary and alarm keys](images/design-language/button.png)

**Anatomy.** `button`: a gradient from `--btn-hi` to `--btn-lo`, a 1px `--edge` border, `--radius-control`, a lit top edge and `--sh-1`, with an embossed label. `button.primary`: a green gradient (`--accent-hi`, `--accent`, `--accent-lo`) with `--gloss` and an engraved white label. `button.danger` colours the label only. `button.attention` is the red key with a lamp.

**States.** Hover flattens the gradient to its lighter end. Pressed, and `aria-pressed="true"`, inverts it and swaps the shadow for `--inset`. Disabled is 55% opacity.

- **Do** use one `primary` in a view, for the thing people came to do, and start its label with a verb.
- **Do** use `button.icon` with an `aria-label` for close, fold and the like.
- **Don't** use the red key for a destructive action. It means someone is waiting; use `danger`.
- **Don't** make a link look like a button.

### SegmentedControl

![Segmented controls: two views, tabs, and focus](images/design-language/segmented-control.png)

**Anatomy.** `.seg`: a recessed track (`--well`, `--inset`, `--radius-md`, 2px padding) of flat buttons at `--fs-md`, with grooves between them. The chosen one is pressed in, in navy: `--select` to `--select-hi`, `--press`, white engraved text. Tabs are the same control.

**States.** Rest is `--muted`, hover is `--text`, chosen is navy. The groove disappears on both sides of the chosen segment.

- **Do** mark the choice with `aria-pressed="true"`, or `aria-selected="true"` with `role="tab"`. The styling reads those attributes.
- **Do** keep it to two to five short labels. Past that, use a select.
- **Don't** use green for the chosen segment. Green acts; navy selects.
- **Don't** put an action in it. Every segment is a choice.

### Field

![Fields: placeholder, filled, focused, a select and a checkbox](images/design-language/field.png)

**Anatomy.** Text inputs, selects and textareas: `--field` with a 1px `--field-edge` border, `--radius-control` and `--inset`. Placeholders are `--muted`. Checkboxes and radios are native, with `accent-color: var(--accent)`.

**States.** Focus adds the ring, offset 1px, and a 4px `--ring` halo.

- **Do** give every field a visible label or an `aria-label`.
- **Do** keep the border at 3 : 1. It is the only thing that marks the field out.
- **Don't** raise a field, or give it the gradient of a button.
- **Don't** use a placeholder as the only label.

### Bubble

![Bubbles: tags, counts under, at and over a limit, badges, and a highlight](images/design-language/bubble.png)

**Anatomy.** A sunken pill for counts, tags and badges (`.tag`, `.count-pill`, `.badge`, `.changed`): `--radius-pill`, `--fs-xs`, `--bubble-in` inside and a lit lower lip. A badge is tinted with 13% of its own text colour over `--badge-bg`.

**States.** A count turns amber at its limit (`.full`) and red over it (`.over`). A tag's text brightens on hover.

- **Do** keep it to a word or two, or a number.
- **Do** set the badge's `color` and let the tint follow.
- **Don't** raise it. The exceptions are the two pills that call for attention: the green Changes pill on work in review, and the red count on a folded tray.
- **Don't** use a bubble as the only sign of a state change.

### Led

![LEDs lit for live, working, idle, needs input and ended, and three unlit](images/design-language/led.png)

**Anatomy.** `.led`: one 14px diode seen head-on, with a 2px bezel (`--led-bezel`), a domed lens in the state's colour, a hot core, a glint and a soft glow. Set the colour with `--led`: `style="--led: var(--led-ok)"`.

**States.** Lit is something happening now. `.led.off` keeps a trace of its colour, with no core and no glow. On the board the working light pulses every 1.4s, and holds still under `prefers-reduced-motion`.

- **Do** put the state in words beside it, or in a `title` if there is no room.
- **Do** keep it at 14px. It is drawn on whole pixels.
- **Don't** use it as a bullet or for a category. A light means live state.
- **Don't** light several on one row.

### Meter

![Meters: healthy, near and over a limit, and the small bar on a card](images/design-language/meter.png)

**Anatomy.** A recessed track (`--well`, `--meter-in`, `--radius-pill`) with a glossy fill: `--led-ok`, `--led-idle` or `--led-waiting`, lightened by 30% at the top. The large one is 10px high ([`web/plan.css`](../web/plan.css)); the one on a card is 6px.

**States.** Green, then amber past the first threshold, then red past the last. The number changes colour with it. On a card, the bar is amber until complete, then green.

- **Do** print the number beside it.
- **Do** give it `role="meter"` or `role="progressbar"` with its values.
- **Don't** go below 6px high or about 3rem wide. In the top bar the board shows only the percentage, since a bar that small said nothing.

### Table

![A table on a raised sheet, with rows at rest, hovered and over the limit](images/design-language/table.png)

**Anatomy.** On a raised sheet, no outer border and no stripes: `--edge-soft` rules between rows, none after the last. Headings are `--muted`, 650, `--fs-sm`. Cells are `--fs-md`. Numbers are right-aligned with tabular figures (`.n`). The rules are in [`web/flow.css`](../web/flow.css).

**States.** A row you can open turns `--surface-2` on hover. A row over its limit is `--warn-tint`.

- **Do** wrap a wide table in its own scroller.
- **Do** say in words why a row is tinted.
- **Don't** box every cell, or recess the table: a table is printed on the sheet.

### Card

![A column with two cards, one selected and one that needs a person, beside a tile](images/design-language/card.png)

**Anatomy.** A column is a well (`--well`, `--well-in`, `--radius`). Cards (`.card`) and tiles (`.tile`) are raised sheets: `--surface-hi` to `--surface`, `--edge-soft` border, lit edge, `--sh-2`. A 3px stripe on a card's left edge is its priority.

**States.** Hover lifts a card to `--sh-3`. Selected has a leaf ring. A card whose agent needs you has a red ring. An active column has a 3px leaf strip along its top.

- **Do** put raised things in wells, and wells in raised things.
- **Don't** put a card in a card.
- **Don't** use the stripe for decoration. It means priority.

### FilterPopover

![The Filter button at rest and open with a count, over the popover it opens](images/design-language/filter-popover.png)

**Anatomy.** One button for all the filters. The button (`.filter-btn`) has a funnel, and a `.count-pill` with how many are on. The popover (`.popover.filter-pop`) is a raised sheet at `--sh-3` with `--radius`: a heading and **Clear all**, then one labelled select per row, then a checkbox.

**States.** Open, or with any filter on, the button stays pressed. The count is hidden at zero. Escape or a click outside closes the popover.

- **Do** apply each filter at once. There is no Apply button.
- **Do** set `aria-expanded` and `aria-controls` on the button.
- **Don't** put the popover inside `.chrome`. It belongs to the page, so it takes the page's colours.
- **Don't** hide search in it. Search stays in the bar.

### TopBar

![The top bar by day and by night: mark, name, search, filter, alarm, views, primary action and live light](images/design-language/top-bar.png)

**Anatomy.** `.topbar.chrome`: navy in both themes, `--surface-hi` to `--surface-lo`. From the left: the mono mark at 1.75rem, the product's name in white with the instance in leaf, search, Filter; then the alarm key if anything is waiting; the views as one segmented control; the primary action; the live light. `.groove` separates the groups.

**States.** The focus ring in the bar is leaf. The alarm key is absent when nothing is waiting. The bar wraps when the window is narrow, and search keeps its room.

- **Do** keep it to one row at 1280px.
- **Do** use the mono mark there. The colour logo sinks into navy.
- **Don't** put destructive actions in it: red text on its buttons fails AA.
- **Don't** give the page a second navy bar.

## Logo

The logo is reserved ([Licence](#licence)). This section is for Steph's own projects.

### Which file

| File | What | Shape | Use it for |
| --- | --- | --- | --- |
| [`logo.svg`](../web/logo.svg) | Full logo, colour | 717 × 597 | Large: a site header, a README, an about page, a splash screen |
| [`logo-mark.svg`](../web/logo-mark.svg) | Disc and K, colour | 636 × 636 | The favicon, app icons, avatars; a square place from 32px |
| [`logo-mono.svg`](../web/logo-mono.svg) | Full logo, one ink | 717 × 597 | Navy, green or leaf grounds; one-colour print |
| [`logo-mark-mono.svg`](../web/logo-mark-mono.svg) | Disc and K, one ink | 636 × 636 | Small, in an interface: the top bar, a footer |

**Colour or mono?** Large, on a neutral ground: the colour logo. Small, or beside text in an interface: the mono mark in
the text's colour. The favicon is the exception. It stays in colour at 16px, because a browser tab's background is not
ours to know.

### Sizes

![Each logo file at its sizes, on paper and on graphite](images/design-language/logo-sizes.png)

| File | Smallest | Comfortable |
| --- | --- | --- |
| `logo.svg`, `logo-mono.svg` | 48px wide | 96px and up |
| `logo-mark.svg` | 32px (16px as the favicon) | 48px and up |
| `logo-mark-mono.svg` | 16px | 20 to 48px; the top bar uses 28px |

Below 48px the D&D turns to mush, so change to the mark. The files have no `width` or `height`: always set one, and let
the other follow.

### Clear space

![The logo and the mark, each with a quarter of its height clear on every side](images/design-language/logo-clear-space.png)

Keep a quarter of the logo's height clear on every side. The mark beside a product name may sit closer on that one
side, but no closer than a quarter: in the top bar it is 0.55rem from the name, at 1.75rem high.

### Backgrounds

![Allowed grounds: colour on paper and graphite, mono on navy, green and leaf. Not allowed: colour on navy or green](images/design-language/logo-grounds.png)

- **Colour:** white, `--bg` or a raised sheet, in either theme. Not navy, where the disc disappears; not green, where the rim does; not a photograph or a pattern.
- **Mono:** any flat ground its ink reads on at 3 : 1. White on navy or green, navy on leaf or paper. The ink is white, `--brand-navy`, or the text colour. Never another hue.
- The letters of a mono file are holes, so the ground shows through them.

### Misuse

![Misuse: recoloured, stretched, rotated, glowing, faded, too small, and a mono file in an img](images/design-language/logo-misuse.png)

Don't recolour the colour logo, stretch it, rotate it, crop it, fade it, redraw it, or add a glow, bevel, gloss or
outline. The skeuomorphic treatment is for the interface, not for the logo.

There is one exception, already shipped: on a raised panel the colour mark may take `filter: var(--logo-shadow)`, a soft
shadow that makes it sit on the sheet. The board does this once, on its docked page.

### Using the mono files

The mono files draw in `currentColor`, which an `<img>` cannot inherit: there they render black. Use the file as a CSS mask:

```css
.brand-mark {
    display: inline-block;
    width: 1.75rem;
    height: 1.75rem;
    background: currentColor;
    -webkit-mask: url(logo-mark-mono.svg) center / contain no-repeat;
    mask: url(logo-mark-mono.svg) center / contain no-repeat;
}
```

- The URL is relative to the stylesheet. A mask does not load from a `file://` page, so serve the page to check it.
- For `logo-mono.svg`, give the box `aspect-ratio: 717 / 597`.
- Pasting the SVG inline works too, once per page: its `<mask>` has a fixed id.
- If the mark is the only name on the page, give it `role="img"` and an `aria-label`. Beside the name, use `aria-hidden="true"`.

### Favicon

```html
<link rel="icon" type="image/svg+xml" href="logo-mark.svg">
```

## Adopting it

1. **Copy the tokens.** Take `web/tokens.css`, add Steph Kennedy's MIT notice at the top (the text is in [`LICENSE`](../LICENSE)), and load it before any other stylesheet.
2. **Copy the components.** There is no separate file. The core (buttons, fields, segments, bubbles, LEDs) is one section of `web/style.css`; take it like this, from the root of this repo:

   ```sh
   sed -n '/^\/\* -* controls/,/^\/\* -* top bar/p' web/style.css | sed '$d' > components.css
   ```

   For the top bar, cards and popovers, take the sections that follow it. Tables are in `web/flow.css`, meters in `web/plan.css`, keycaps in `web/shortcuts.css`.
3. **Copy the logo, if the project is Steph's.** `logo-mark.svg` for the favicon, `logo-mark-mono.svg` for the bar, `logo.svg` for large uses. If it isn't, use your own mark in those places.
4. **Start from this page.** Save it beside the files above and serve the folder:

```html
<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Workshop</title>
    <link rel="icon" type="image/svg+xml" href="logo-mark.svg">
    <link rel="stylesheet" href="tokens.css">
    <link rel="stylesheet" href="components.css">
    <style>
        * { box-sizing: border-box; }
        body { margin: 0; min-height: 100vh; background: linear-gradient(var(--bg-hi), var(--bg)) fixed; color: var(--text); font: var(--fs-base)/1.45 var(--font); }
        .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; padding: 0.5rem 0.9rem; background: linear-gradient(var(--surface-hi), var(--surface-lo)); border-bottom: 1px solid var(--edge); box-shadow: inset 0 1px 0 var(--hl), var(--bar-foot), var(--sh-2); }
        .bar h1 { display: flex; align-items: center; gap: 0.55rem; margin: 0 auto 0 0; font-size: var(--fs-lg); text-shadow: var(--emboss); }
        .brand-mark { width: 1.75rem; height: 1.75rem; background: currentColor; -webkit-mask: url(logo-mark-mono.svg) center / contain no-repeat; mask: url(logo-mark-mono.svg) center / contain no-repeat; }
        .sheet { max-width: 32rem; margin: 1rem; padding: 1rem; background: linear-gradient(var(--surface-hi), var(--surface)); border: 1px solid var(--edge-soft); border-radius: var(--radius); box-shadow: inset 0 1px 0 var(--hl), var(--sh-2); }
        .sheet h2 { margin: 0 0 0.5rem; font-size: var(--fs-lg); color: var(--heading); text-shadow: var(--emboss); }
    </style>
</head>
<body>
    <header class="bar chrome">
        <h1><i class="brand-mark" aria-hidden="true"></i>Workshop</h1>
        <span class="seg" role="group" aria-label="View">
            <button aria-pressed="true">List</button>
            <button aria-pressed="false">Chart</button>
        </span>
        <button class="primary">New item</button>
    </header>
    <main class="sheet">
        <h2>Benches <span class="tag">3</span></h2>
        <p><i class="led" style="--led: var(--led-ok)"></i> All running</p>
        <label>Name <input value="Bench 1"></label>
        <button>Save</button>
    </main>
</body>
</html>
```

**Themes.** Dark is the default, and light follows the system setting. To let people choose, copy `web/prefs.js` too. It
rewrites the light rule so that `data-theme="light"` or `"dark"` on `<html>` wins, and it finds the rule by its exact
form: keep `@media (prefers-color-scheme: light) { :root { … } }` as it is. It stores the choice in `localStorage`
under `kanban.theme`; change the `kanban.` prefix in your copy.

| Safe to change | Change with care | Leave alone |
| --- | --- | --- |
| `--font` and `--mono` | Neutrals: check text at 4.5 : 1 and `--field-edge` at 3 : 1, in both themes and in `.chrome` | Token names: components depend on them |
| `--series-*`, `--t-*`, `--p-*`: they are the board's data colours | The type scale: move all the steps together | The jobs: green acts, navy selects, leaf highlights, amber warns, red alarms |
| Spacing, for a denser or roomier product | Radii: keep their order | Light from above, and the `--hl` edge |
| Tokens you don't use: delete them, unless another token reads them | `--accent-hi` and `--alarm-hi`: never lighter | The brand tokens, in Steph's projects. In anyone else's, replace them, and `.chrome` with them |

New colours go in `tokens.css` with a name, a value for each theme, and a contrast check. Nothing outside that file has
a colour, a font size or a radius of its own.

## All tokens

Every token in `web/tokens.css`. A dash means the light theme uses the dark value. `test/design-language.test.js` fails
if these tables and the file disagree.

### Brand

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--brand-navy` | – | `#1d3661` | The logo's disc. The top bar, headings and what is selected by day; the tint in every neutral. |
| `--brand-green` | – | `#007d00` | The logo's K. The one primary action, and the ok state. |
| `--brand-leaf` | – | `#a7cf8d` | The logo's D&D. Highlights: active strips, the selected ring, accent text by night. Never text on white (1.8 : 1). |

### Surfaces and text

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#e1e6ee` | `#0f1626` | Page, bottom of the gradient. Holds `--text` and `--muted`. |
| `--bg-hi` | `#eaeef4` | `#131b2d` | Page, top of the gradient. |
| `--surface` | `#f5f7fa` | `#1b2437` | Raised sheet, bottom of the gradient. Holds `--text`, `--muted`, `--heading` and every state colour. |
| `--surface-hi` | `#fcfdfe` | `#222c42` | Raised sheet, top of the gradient. |
| `--surface-lo` | `#edf1f6` | `#182032` | Bottom of the longer gradient on the top bar and the docked page. |
| `--surface-2` | `#e8edf4` | `#232d44` | Hovered row, count bubble. |
| `--well` | `#d9e0ea` | `#0b111d` | Recessed area: columns, segmented tracks, code, tags. |
| `--well-edge` | `rgb(29 54 97 / 0.08)` | `rgb(167 207 141 / 0.05)` | Hairline round a well. |
| `--field` | `#ffffff` | `#0e1524` | Inside an input. |
| `--field-edge` | `#7f8ca3` | `#64759a` | Input border, at least 3 : 1 on `--field` and `--surface`. |
| `--text` | `#14213a` | `#e8edf5` | Body text. |
| `--muted` | `#4d5b73` | `#9fadc4` | Secondary text, labels, placeholders. |
| `--heading` | `#1d3661` | `#c9d6ee` | Headings. Navy by day. |
| `--edge` | `#7f8ca3` | `#060a12` | Border of a button or keycap. |
| `--edge-soft` | `#c2cbd8` | `#0a0f1a` | Border of a sheet; table rules. |
| `--border` | `#c2cbd8` | `#2c3852` | Rules inside rendered text. |
| `--term-bg` | `#fbfcfd` | `#0b111d` | Terminal background. |
| `--term-selection` | `rgb(29 54 97 / 0.22)` | `rgb(143 176 230 / 0.35)` | Terminal selection. |
| `--backdrop` | `rgb(20 33 58 / 0.45)` | `rgb(3 6 12 / 0.6)` | Behind a modal dialog. |

### Materials

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--hl` | `rgb(255 255 255 / 0.9)` | `rgb(255 255 255 / 0.08)` | The lit top edge of anything raised, and the lit lower lip of anything recessed. |
| `--emboss` | `0 1px 0 rgb(255 255 255 / 0.8)` | `0 -1px 0 rgb(0 0 0 / 0.6)` | `text-shadow` for text printed into the surface: headings, button labels. |
| `--btn-hi` | `#ffffff` | `#2c3852` | Button gradient, top; the whole button on hover. |
| `--btn-lo` | `#e3e9f1` | `#222c42` | Button gradient, bottom. |
| `--btn-down` | `#d0d9e5` | `#161e2f` | Pressed button, top. |
| `--groove` | `linear-gradient(to right, rgb(20 33 58 / 0.22) 50%, var(--hl) 50%)` | `linear-gradient(to right, rgb(0 0 0 / 0.38) 50%, var(--hl) 50%)` | The recessed line between grouped controls, 2px wide: shade, then light. |
| `--glint` | – | `#ffffff` | Pure light, mixed into glossy gradients. |
| `--shade` | – | `#000000` | Pure shade, mixed into LED lenses. |

### Shadows

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--sh-1` | `0 1px 1px rgb(20 33 58 / 0.14)` | `0 1px 1px rgb(0 0 0 / 0.5)` | Low: buttons, keycaps, banners. |
| `--sh-2` | `0 1px 2px rgb(20 33 58 / 0.12), 0 4px 10px -4px rgb(20 33 58 / 0.18)` | `0 1px 2px rgb(0 0 0 / 0.5), 0 6px 14px -6px rgb(0 0 0 / 0.65)` | Middle: cards, tiles, trays, the top bar. |
| `--sh-3` | `0 2px 4px rgb(20 33 58 / 0.1), 0 14px 32px -8px rgb(20 33 58 / 0.32)` | `0 2px 6px rgb(0 0 0 / 0.5), 0 18px 40px -10px rgb(0 0 0 / 0.75)` | High: popovers, dialogs, toasts, a hovered card. |
| `--shadow` | – | `var(--sh-1)` | The default: `--sh-1`. |
| `--inset` | `inset 0 1px 2px rgb(20 33 58 / 0.16)` | `inset 0 1px 3px rgb(0 0 0 / 0.6)` | Inputs, segmented tracks, code wells, pressed buttons. |
| `--well-in` | – | `inset 0 2px 4px rgb(0 0 0 / 0.08)` | Large wells such as columns. |
| `--press` | – | `inset 0 1px 3px rgb(0 0 0 / 0.45)` | A coloured key held down; the chosen segment. |
| `--gloss` | – | `inset 0 1px 0 rgb(255 255 255 / 0.35)` | The bright top edge of a coloured key. |
| `--gloss-soft` | – | `inset 0 1px 0 rgb(255 255 255 / 0.12)` | The same, on the dark toast. |
| `--engrave` | – | `0 -1px 0 rgb(0 0 0 / 0.35)` | `text-shadow` for white text on a coloured key. |
| `--bubble-in` | – | `inset 0 1px 1px rgb(0 0 0 / 0.14)` | Inside a bubble. |
| `--meter-in` | – | `inset 0 1px 2px rgb(0 0 0 / 0.25)` | Inside a meter’s track. |
| `--meter-foot` | – | `inset 0 -1px 0 rgb(0 0 0 / 0.15)` | The lower edge of a meter’s fill. |
| `--drop` | – | `0 1px 1px rgb(0 0 0 / 0.3)` | Under a small raised pill. |
| `--bar-foot` | – | `0 1px 0 rgb(0 0 0 / 0.25)` | Under the top bar. |
| `--led-rim` | – | `inset 0 0 0 1px rgb(0 0 0 / 0.35), 0 0 0 1px rgb(0 0 0 / 0.45)` | Round an LED’s bezel. |
| `--led-dent` | – | `inset 0 1px 2px rgb(0 0 0 / 0.5)` | Inside an unlit LED. |
| `--logo-shadow` | – | `drop-shadow(0 2px 3px rgb(0 0 0 / 0.3))` | A `filter`, for the colour mark on a raised panel. See Logo. |

### Action, selection, focus and highlight

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--accent` | – | `#007d00` | Primary button, body of the gradient; checkboxes. |
| `--accent-hi` | – | `#188618` | Primary button, top. The lightest stop white text sits on. |
| `--accent-lo` | – | `#006400` | Primary button, bottom. |
| `--accent-edge` | `#004a00` | `#002e00` | Primary button, border. |
| `--accent-ink` | – | `#ffffff` | Text on the primary button. |
| `--accent-text` | `#006b00` | `#a7cf8d` | Accent-coloured text on a surface. |
| `--select` | `#1d3661` | `#2d4a7c` | The chosen segment, top. |
| `--select-hi` | `#2b4b82` | `#3a5c96` | The chosen segment, bottom. |
| `--select-ink` | – | `#ffffff` | Text on the chosen segment. |
| `--focus` | `#1d3661` | `#8fb0e6` | Focus ring; links. |
| `--ring` | `rgb(29 54 97 / 0.3)` | `rgb(143 176 230 / 0.35)` | The soft halo round a focused field. |
| `--leaf-tint` | `#e4f0dc` | `#1e3324` | Tint behind leaf highlights. |
| `--leaf-line` | `#8dbf6e` | `#a7cf8d` | The strip on an active column; drop markers. |
| `--sel-ring` | `#4f8f35` | `#a7cf8d` | Ring round the selected card. |

### States

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--busy` | `#2a57a8` | `#8fb0e6` | Working. Blue, from the navy. |
| `--idle` | `#7d5800` | `#e8b54e` | Waiting quietly. Amber. |
| `--waiting` | `#b3261e` | `#ff8a80` | Needs a person. Red. |
| `--ended` | `#5f6b80` | `#8d99ad` | Over. Grey. |
| `--ok` | `#006b00` | `#a7cf8d` | Success. |
| `--warn` | `#8a5400` | `#f2b33d` | Warning, near a limit. |
| `--danger` | `#b3261e` | `#ff8a80` | Error, over a limit, a destructive action’s label. |
| `--waiting-tint` | `#f7dcd9` | `#45232a` | Error banner, over-limit bubble. |
| `--busy-tint` | `#dde6f5` | `#1c2c4a` | Information banner. |
| `--ok-tint` | `#e4f0dc` | `#1e3324` | Success tint. |
| `--warn-tint` | `#f6ead2` | `#3a2f1a` | Warning row or bubble. |
| `--alarm-hi` | – | `#d64035` | Red key, top. The lightest stop white text sits on. |
| `--alarm` | – | `#c9352b` | Red key, body. |
| `--alarm-lo` | – | `#b52a21` | Red key, bottom. |
| `--alarm-edge` | – | `#8f1e17` | Red key, border. |
| `--alarm-ink` | – | `#ffffff` | Text on the red key. |
| `--alarm-led` | – | `#ffe9e6` | The lamp on the red key. |
| `--s-busy` | – | `var(--busy)` | Agent working: `--busy`. |
| `--s-idle` | – | `var(--idle)` | Agent idle: `--idle`. |
| `--s-waiting` | – | `var(--waiting)` | Agent needs you: `--waiting`. |
| `--s-ended` | – | `var(--ended)` | Agent gone: `--ended`. |

### LEDs, badges and the toast

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--badge-bg` | `#f1f4f8` | `#0b111d` | Base that a badge’s own colour is mixed into, at 13%. |
| `--led-bezel` | `#c3cbd7` | `#46526a` | Bezel, lit side. |
| `--led-bezel-lo` | `#98a3b5` | `#262f42` | Bezel, shaded side. |
| `--led-busy` | `#3d7fe0` | `#4f93f7` | Lens: working. |
| `--led-idle` | `#e2a72e` | `#eab24a` | Lens: idle. Also a meter past its first threshold. |
| `--led-waiting` | `#ef4136` | `#ff5a4e` | Lens: needs a person. Also a meter past its last threshold. |
| `--led-ended` | `#98a3b5` | `#5f6b80` | Lens: ended. |
| `--led-ok` | `#22a722` | `#2fbf2f` | Lens: ok. Also a healthy or complete meter. |
| `--led-off-lens` | – | `#3a3d44` | Unlit lens, centre. |
| `--led-off-rim` | – | `#111317` | Unlit lens, edge. |
| `--toast-hi` | – | `#3a4560` | Toast, top. |
| `--toast-lo` | – | `#232b3d` | Toast, bottom. |
| `--toast-edge` | – | `#05080f` | Toast, border. |
| `--toast-ink` | – | `#f1f4f9` | Text on a toast. |

### Data: diffs, priorities, types and charts

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--add` | `#1f6f3f` | `#7fd39b` | Diff: added, text. |
| `--add-bg` | `#e3f3e8` | `rgb(76 175 122 / 0.14)` | Added line. |
| `--add-num` | `#c9e8d4` | `rgb(76 175 122 / 0.24)` | Added line’s number. |
| `--del` | `#b3261e` | `#ff8a80` | Diff: removed, text. |
| `--del-bg` | `#fbe9e7` | `rgb(229 83 75 / 0.14)` | Removed line. |
| `--del-num` | `#f5d2ce` | `rgb(229 83 75 / 0.24)` | Removed line’s number. |
| `--hunk-bg` | `#e6edf8` | `rgb(91 156 240 / 0.12)` | Hunk header. |
| `--sel-bg` | `#e4f0dc` | `rgb(167 207 141 / 0.2)` | Selected lines. |
| `--p-urgent` | `#c52f25` | `#ff6b61` | Priority stripe: urgent. |
| `--p-high` | `#d99a1e` | `#eab24a` | Priority stripe: high. |
| `--p-normal` | – | `transparent` | Priority stripe: none. |
| `--p-low` | `#a3adbd` | `#5f6b80` | Priority stripe: low. |
| `--t-feature` | `#2a57a8` | `#8fb0e6` | Type label: feature. |
| `--t-bug` | `#b3261e` | `#ff8a80` | Type label: bug. |
| `--t-content` | `#7442b0` | `#c9a2f0` | Type label: content. |
| `--t-chore` | `#4d5b73` | `#9fadc4` | Type label: chore. |
| `--t-idea` | `#7d5800` | `#e8b54e` | Type label: idea. |
| `--series-1` | `#257de0` | `#338ced` | Chart series 1. Take them in order. |
| `--series-2` | `#f47230` | `#e76624` | Chart series 2. Take them in order. |
| `--series-3` | `#00b894` | `#00a888` | Chart series 3. Take them in order. |
| `--series-4` | `#f2a600` | `#d28e05` | Chart series 4. Take them in order. |
| `--series-5` | `#ee7fac` | `#e24d8b` | Chart series 5. Take them in order. |
| `--series-6` | `#008a17` | `#0aac23` | Chart series 6. Take them in order. |
| `--series-7` | `#6a4ce2` | `#9887ef` | Chart series 7. Take them in order. |
| `--series-8` | `#ec4647` | `#eb6263` | Chart series 8. Take them in order. |
| `--series-other` | `#a3adbd` | `#6b7891` | Chart: everything else. |
| `--chart-grid` | `#dde3ec` | `#26314a` | Chart gridlines. |
| `--chart-axis` | `#b4bfcf` | `#46526a` | Chart axes. |

### Radii

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--radius` | – | `10px` | Panels: columns, tiles, popovers, dialogs. |
| `--radius-md` | – | `8px` | Cards, wells, toasts, segmented tracks. |
| `--radius-control` | – | `6px` | Buttons, inputs, segments, keycaps. |
| `--radius-sm` | – | `4px` | Inline code, small toggles. |
| `--radius-xs` | – | `2px` | Swatches, thin bars. |
| `--radius-pill` | – | `999px` | Bubbles, meters. |

### Type sizes

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--fs-xs` | – | `0.6875rem` | Bubbles, tile labels, chart text. |
| `--fs-sm` | – | `0.75rem` | Hints, table headings, card footers. |
| `--fs-md` | – | `0.8125rem` | Segments, table text, column headings. |
| `--fs-base` | – | `0.875rem` | Body, buttons, inputs. |
| `--fs-lg` | – | `1rem` | Section headings, the name in the top bar. |
| `--fs-xl` | – | `1.25rem` | A record’s title, large percentages. |
| `--fs-2xl` | – | `1.625rem` | Figures on tiles. |

### Fonts

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--font` | – | `system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif` | Everything. |
| `--mono` | – | `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` | Code, keys, paths, diffs, terminals. |

### In the top bar

`.chrome` sets these, in both themes. Everything else comes from the page's theme.

| Token | Value |
| --- | --- |
| `--surface-hi` | `#2b4b82` |
| `--surface-lo` | `#1d3661` |
| `--surface` | `#22406f` |
| `--surface-2` | `#2a4a7f` |
| `--well` | `#152a4d` |
| `--field` | `#142849` |
| `--field-edge` | `#6f86b3` |
| `--well-edge` | `rgb(0 0 0 / 0.2)` |
| `--text` | `#ffffff` |
| `--muted` | `#c8d4ea` |
| `--heading` | `#ffffff` |
| `--accent-text` | `#a7cf8d` |
| `--edge` | `#0c1a33` |
| `--edge-soft` | `#10213f` |
| `--border` | `#3a5a90` |
| `--hl` | `rgb(255 255 255 / 0.16)` |
| `--emboss` | `0 -1px 0 rgb(0 0 0 / 0.45)` |
| `--btn-hi` | `#36588f` |
| `--btn-lo` | `#284679` |
| `--btn-down` | `#172c52` |
| `--select` | `#0f203d` |
| `--select-hi` | `#142849` |
| `--inset` | `inset 0 1px 3px rgb(0 0 0 / 0.45)` |
| `--groove` | `linear-gradient(to right, rgb(0 0 0 / 0.38) 50%, rgb(255 255 255 / 0.16) 50%)` |
| `--focus` | `#a7cf8d` |
| `--ring` | `rgb(167 207 141 / 0.4)` |
| `--idle` | `#f2c35e` |
| `--warn` | `#f2c35e` |
| `--danger` | `#ff9b92` |
| `--led-bezel` | `#5a6f96` |
| `--led-bezel-lo` | `#2a3f66` |
