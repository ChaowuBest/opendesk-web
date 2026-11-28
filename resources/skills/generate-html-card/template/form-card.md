---
card-type: form-card
extends: ../cardspec.md
---

# Form Card (inputs & selects)

A card wrapping one control — pickers, quick edits, filters ("Select Client"). One label + one control per card; multi-field forms are `detail-card.md` territory with real inputs.

## Composition

`label → control (+ trailing adornments)`

### Select

In an OpenDesk immersive-desktop card, the host supplies the Select runtime and design tokens when the card contains a `data-od-select-mount` container. Use a unique ID per control and listen for `change` on its button. For a standalone file, inline the same runtime and CSS before calling the API.

```html
<div class="card form">
    <label class="lab" for="client-picker">Select Client</label>
    <div id="client-picker-host" data-od-select-mount></div>
</div>
<script>
    const host = document.getElementById('client-picker-host');
    host.innerHTML = OpenDeskSelect.renderDropdownSelect({
        id: 'client-picker',
        label: 'Select Client',
        value: 'john',
        options: [
            { value: 'john', label: 'John Doe', description: 'john.doe@company.com' },
            { value: 'maya', label: 'Maya Lin', description: 'maya.lin@company.com' }
        ],
        showDescription: true,
        compact: true,
        minPanelWidth: 160
    });
    OpenDeskSelect.bindDropdownSelects(host);
</script>
```

```css
.form { gap: 6px; }
.lab { font-size: 11px; font-weight: 600; color: var(--ink-2); }
.ctl {
    display: flex;
    align-items: center;
    min-height: 38px;
    padding: 0 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--card-2);
}
.ctl:focus-within {
    outline: 2px solid color-mix(in oklab, var(--tone) 55%, transparent);
}
```

Set `showLeading` and provide an option's `leading` slot for trusted icon or avatar markup. Set `matchTriggerWidth: false` to size the panel to its options, or `true` to match the trigger exactly. Use `panelAlign: 'end'` to align the panel with the end of the trigger. The shared component handles the chevron, focus, selection and keyboard navigation.

### Text input variant

Same `.ctl` shell; replace the value spans with a real `<input>` styled `background:transparent; border:none; outline:none; color:var(--ink); font:inherit; width:100%`. Placeholder = `--ink-3`. Focus ring via `.ctl:focus-within` (token-derived — do not remove outlines).

## Size behavior

- Below ~200px, omit `showDescription` to leave room for the selected value and chevron.

## Do / Don't

- DO always show the `<label>`/`.fl` — never placeholder-as-label.
- DO set explicit `background`/`color`/`border` on controls — UA default styling is the one thing that breaks dark parity.
- DON'T put a submit button in the same card as a single picker; pair controls with the actions of the card that owns the workflow.
