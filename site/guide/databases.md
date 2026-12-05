# Databases

<Shot name="databases.png" alt="The Databases module with a connection tree and a query tab" caption="Connections, schemas and tables on the left; SQL tabs on the right." />

Connect to **PostgreSQL** or **MySQL** with user and password. Passwords live in the encrypted key store, never in the database or the logs.

## Browse and query

- A tree of schemas, tables and columns.
- SQL tabs that survive restarts, with schema-aware autocomplete. The **+SQL** button on a schema opens a tab already scoped to it, so you do not write `schema.table`.
- A read-only switch per connection: the server refuses anything that writes.
- Query history, with the 30-second limit and the 100-row display kept deliberately light.

## Table editor

<Shot name="table-editor.png" alt="The table editor with columns, keys and a review dock" caption="Change columns, keys and foreign keys; review the statements before applying." />

Click a table to edit it: columns with type, primary key, auto increment, not null and default; rename the table; add, change or drop **foreign keys** with their ON DELETE and ON UPDATE actions.

Nothing runs until you review it. The dock lists the exact `ALTER` statements. Apply runs them: all or nothing on PostgreSQL, one after the other on MySQL (which cannot undo). A step that loses data asks for a second click.

## Create

Create a schema or database, and a table, from the sidebar.

## Reverse sync: database to data model

Right-click a connection or schema → **Export to data model**, choose the tables you want (not always the whole database), and uTerm draws the ER diagram.

## Delete tables

<Shot name="delete-tables.png" alt="The confirmation dialog showing connection, database and tables" caption="The confirmation names the connection, the database or schema, and every table." />

- <span class="kbd">Ctrl</span>/<span class="kbd">⌘</span>-click toggles a table; <span class="kbd">Shift</span>-click selects a range. One schema at a time; views are not selectable.
- **Delete…** in the bar at the bottom, or right-click → Delete.
- The dialog shows the connection (name, driver, user@host:port), the database or schema, and the list of tables. **Cancel** is the default button.
- An optional, off-by-default box also deletes what depends on them (`CASCADE` on PostgreSQL; foreign key checks off for that drop only on MySQL).
- Open editors of the dropped tables close, and the list reloads.
