# Diagrams

<Shot name="diagrams.png" alt="A flow diagram with steps and a decision" caption="A flow per project; any step can open a diagram of its own." />

## Flows

Per project: start, step, decision, end and note. Any step can open **a diagram of its own**, as many levels deep as you want. Duplicate a diagram with everything inside it.

### Editing

- Drag with the left button to select several elements (or Ctrl/Shift+click, also for arrows); a change applies to all of them. Drag with the right button to move around.
- **Style:** fill and border with opacity, icon colour, and the text's colour, size, bold and italic.
- **Lines:** choose how arrows are drawn (square, rounded, curved, straight) once, for every diagram; any arrow can still have its own.

## Data models (ER)

<Shot name="er-model.png" alt="An ER diagram with one table selected and its foreign keys lit" caption="Select a table and every foreign key line that touches it lights up; the rest fade back." />

- Tables with columns, types, primary keys and relationships in crow's-foot notation.
- Select a table to light every line that touches it: the foreign keys it holds and those pointing at it. The key columns on both ends light up too.
- A line whose two columns have different types is drawn red and dashed.
- ON DELETE and ON UPDATE actions per relationship.
- Build one from a real database with **Export to data model** (see [Databases](./databases)).
