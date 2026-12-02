# Frontend checks

Run `npm test` with Node.js 24 or newer. Run `npm run build` with Python 3. Install dependencies with `npm ci` first.

The automated checks cover call-record rules, assignments, response history, clinic arrival and clearing, resources, event-owned venue selection, mapless fullscreen, toolbar counts and Level, themes, team locations, row editing, and save/conflict behavior through browser API mocks and a real HTTP backend.

`npm run test:access` runs the shared-backend checks separately. It tests real
HTTP requests, temporary-password rotation, manager-only account administration,
access to all shows by role, viewer write denial, CSRF and origin checks, session revocation,
duplicate-action prevention, access audit records, and database persistence.
The manager UI is also exercised against that server through the in-memory DOM.
These checks are included in `npm test` and use only synthetic records.

`npm run test:offline` also checks IndexedDB durability, offline reload, retained drafts, reconnect, session expiry, duplicate receipts, field and unit conflicts, Yjs text convergence, concurrent tabs, database restart, and live backup/restore.

## Browser review

Run `npm run dev` and open http://localhost:8080.

- Check that entry opens the Shows menu with show name, venue, date, and Dispatch. Filter by preset and custom venues, open a show, and return using Shows. Check top navigation and Log out in shared mode. Create shows using each preset venue and a custom venue.
- Check the Calls toolbar, Level, and all call columns at your normal laptop width and in fullscreen.
- Edit the event venue from Bill Graham to another venue. The map tab should disappear and fullscreen should keep the board. Restore Bill Graham and confirm the map is available.
- Create a call, assign a unit, and advance it through arrival at Main Medical. The marker should move to Main Medical. Clear unit should leave blue In clinic care while making the unit available.
- Activate 911 with no EMS details entered. It should stay in place. Enter details through More when needed.
- Add a supporting resource task, change the unit's map location, and check Resources options. Complete the task and check remaining workload colors and Level.
- Check search, open and closed filters, clinic visibility, history, print, and event backups.
- In shared mode, check Manage users, creating each role, disabling and re-enabling an account, and resetting a password. Confirm every dispatcher can dispatch every show and every viewer can view every show. Create another show while those accounts have the menu open and check that it appears automatically. Confirm that dispatchers and viewers cannot see manager controls. Check the user dialog at phone widths as well as desktop widths.

The functional checks use an in-memory DOM. They do not verify browser layout. A live browser preview was unavailable in the editing environment for this package.

## Responsive layout review

Call rows become labeled cards at viewport widths up to 1000 CSS pixels, with
larger controls in that layout. Above 1000 CSS pixels, the original desktop
styles remain unchanged, including the original table widths and overflow rules.

- Check widths of 320, 375, 430, 540, 768, 820, 1000, 1024, 1180, and 1440 CSS pixels.
- Check a phone in portrait and landscape, a foldable folded and unfolded, and an iPad in both orientations and split screen. Resize without reloading while a call has unsaved text.
- On cards, check every field label, notes, response actions, More, Resources, custom resource input, and empty/closed call views. Hidden rows and panels should stay hidden.
- Above 1000 CSS pixels, compare the header, calls table, controls, map, fullscreen view, and print layout against the original desktop version. Check both mouse and touch input modes.
- Check venue controls, the unit picker, map labels, the unit list, and the selected-unit inspector. Repeat in fullscreen and confirm the Exit control remains reachable by scrolling.
- Open event editing and response dialogs with the on-screen keyboard visible. Check scrolling, close buttons, text size, and the phone's safe areas.
- Use VoiceOver or another screen reader to check the table, column headers, labeled inputs, and call actions. Check print preview separately.

The automated card check verifies field names, table roles, editing, saved values,
and row identity across filters. Actual device rendering still needs the browser
review above.
