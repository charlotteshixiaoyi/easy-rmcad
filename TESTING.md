# Frontend checks

Run `npm test` with Node.js 24 or newer. Run `npm run build` with Python 3. There are no npm dependencies.

The automated checks cover call-record rules, assignments, response history, clinic arrival and clearing, resources, event-owned venue selection, mapless fullscreen, toolbar counts and Level, themes, team locations, row editing, and save/conflict behavior through browser API mocks. The package has no server implementation or server tests.

## Browser review

Run `npm run dev` and open http://localhost:8080.

- Check the Calls toolbar, Level, and all call columns at your normal laptop width and in fullscreen.
- Edit the event venue from Bill Graham to another venue. The map tab should disappear and fullscreen should keep the board. Restore Bill Graham and confirm the map is available.
- Create a call, assign a unit, and advance it through arrival at Main Medical. The marker should move to Main Medical. Clear unit should leave blue In clinic care while making the unit available.
- Activate 911 with no EMS details entered. It should stay in place. Enter details through More when needed.
- Add a supporting resource task, change the unit's map location, and check Resources options. Complete the task and check remaining workload colors and Level.
- Check search, open and closed filters, clinic visibility, history, print, and event backups.

The functional checks use an in-memory DOM. They do not verify browser layout. A live browser preview was unavailable in the editing environment for this package.
