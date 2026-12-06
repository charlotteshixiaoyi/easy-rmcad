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

`npm run test:wheelchairs` checks show-specific inventory, setup, resource reuse, transport, arrival, clearing, cancellation and returns, discharge, handoffs, unavailable chairs, permissions, backups, live updates, and offline conflicts. It also checks that competing requests cannot take the last chair twice. These checks are included in `npm test`.

## Browser review

Run `npm run dev` and open http://localhost:8080.

- Check that entry opens the Shows menu with show name, venue, date, and Dispatch. Filter by preset and custom venues, open a show, and return using Shows. Check top navigation and Log out in shared mode. Create shows using each preset venue and a custom venue.
- Check the Calls toolbar, Level, and all call columns at your normal laptop width and in fullscreen.
- Check that the compact header shows the current show, venue, clock, save state, and navigation. Use Admin tools to change show or year and create a show. Use Add units / posts for new units, posts, and wheelchair counts. Admin tools retains show details and existing-unit management and matches the Setup button's font and box. Select units from the board, map, list, and roster; each should open the same controls without changing records. Check both themes and that Board and Map remain available in fullscreen.
- Edit the event venue from Bill Graham to another venue. The map tab should disappear and fullscreen should keep the board. Restore Bill Graham and confirm the map is available.
- Create a call, assign a unit, and advance it through arrival at Main Medical. The marker should move to Main Medical. Clear unit should leave blue In clinic care while making the unit available.
- Activate 911 with no EMS details entered. It should stay in place. Click 911 to show or hide Transport destination, EMS agency, and Responding apparatus/unit directly under the call.
- Add a supporting resource task, change the unit's map location, and check Resources options. Complete the task and check remaining workload colors and Level.
- Create a show and check the red Set up wheelchair tracking button. Set clinic and table service counts. Check the compact counts and the icons on team boxes and map markers without changes to team names. Request a wheelchair through Resources, then choose Wheelchair when transporting; only one chair should be used. Arrive at clinic and clear the unit to make the chair available there.
- Cancel a call with a wheelchair and choose its return location, or choose Later and return it from the wheelchair panel. Check discharge, an early unit clear, handoff, and unavailable chairs under More. Repeat with two dispatchers and an offline device, then confirm counts after reconnecting.
- Check search, open and closed filters, clinic visibility, history, print, and event backups.
- In shared mode, check Manage users, creating each role, disabling and re-enabling an account, and resetting a password. Confirm every dispatcher can dispatch every show and every viewer can view every show. Create another show while those accounts have the menu open and check that it appears automatically. Confirm that dispatchers and viewers cannot see manager controls. Check the user dialog at phone widths as well as desktop widths.

The functional checks use an in-memory DOM. Browser layout needs the review below in addition to those checks.

## Map navigation

`npm run test:map` checks live slider updates from 50% to 300%, panning at each zoom level, fitted SVG coordinate conversion, focus preservation, click placement, unit dragging, pointer cancellation, redraws, and Reset. These checks are also included in `npm test`.

- In Venue 3D at Bill Graham, confirm the level buttons, Pit, additional locations, Zoom, and Reset share the map toolbar, with no venue heading, rotation buttons, or pan hint above the map. Drag the Zoom slider right to enlarge the map and left to shrink it. Check the percentage updates while dragging. Focus the slider and use the arrow keys, Home, and End.
- Drag the map background or a floor with a mouse and with one finger. Check that the map follows the pointer at 50%, 100%, and 300%, including outside the map edge. Release, cancel, or press Escape and check that movement stops.
- Select a unit, then pan across a different post. Its assignment should stay the same. A click on that post should still place the selected unit, and dragging a unit marker should still move that unit.
- Pan to a floor and then zoom. The center of the view should keep the same focus. Change status, change floor, and switch tabs; the zoom setting should remain. Use Reset to restore all floors, the default angle, centered panning, and 100% zoom.
- Repeat in both themes, fullscreen, and at phone widths. Confirm the slider stays horizontal and fits within the map card.

## Shared edit indicators

`npm run test:collaboration` checks the shared field model, concurrent text and choice edits, raw whitespace, cursor positions, deterministic older actions, draft upgrades, durable retries, length-limit recovery, stream authentication, show isolation, editor presence, role revocation, and compatibility with servers without the new features. It also retains the earlier highlight and draft checks.

- Open the same show using two different accounts. Change a call field, response, and unit post in one. The other account should see the confirmed change highlighted with the editor's initials after synchronization. Hover the marker for the full username and time.
- Opening a show should not flash old edits. Your own edits should not receive another-dispatcher labels. Repeated polls should not restart the highlight, which clears after about ten seconds.
- Type in a shared text field while the other dispatcher types elsewhere in the same field. Both edits should appear on both screens without refresh or routine conflict review. Keep a searchable dropdown open while another user changes that choice; its local search query must remain intact.
- Save CC / Notes in one account and leave its cursor in the field. Wait for the other account to receive it, then edit the same notes there. The first account should receive the new text and a shared-edit marker without blurring or refreshing.
- Keep typing in CC / Notes while the other account inserts text. Both sets of characters must remain after refreshing. Repeat for Location and EMS text. Test concurrent age, sex, reporter, and nature changes; the result must be one valid value, with no combined ages or labels.
- Open an existing workspace with a rejected local CC / Notes draft. Once the latest show is downloaded, that draft should appear in Review changes instead of silently covering the shared value. Both versions must remain available until reviewed.
- After the service worker has cached the board, disconnect one browser, enter text, and reload it while offline. Edit another part of the same note in the online account, reconnect the first, and confirm both edits merge and remain after another refresh.
- Test Japanese or another composition input while another account inserts text. The active composition should stay intact and both changes should merge when it finishes. Test local text undo without undoing the other account's work.
- A viewer should receive live changes with inputs disabled. Signing out, closing the other tab, disabling its account, or resetting its password should remove its editing indicators.

## Responsive layout review

Call rows become labeled cards at viewport widths up to 1000 CSS pixels, with
larger controls in that layout. Above 1000 CSS pixels, the call table keeps its
existing default widths and overflow rules. The compact header is shared by both layouts.

- Check widths of 320, 375, 430, 540, 768, 820, 1000, 1024, 1180, and 1440 CSS pixels.
- Check a phone in portrait and landscape, a foldable folded and unfolded, and an iPad in both orientations and split screen. Resize without reloading while a call has unsaved text.
- On cards, check every field label, notes, response actions, More, Resources, custom resource input, and empty/closed call views. Hidden rows and panels should stay hidden.
- Above 1000 CSS pixels, check the compact header, calls table, controls, map, fullscreen view, and print layout. Check both mouse and touch input modes.
- Check venue controls, the unit picker, map labels, the unit list, and the selected-unit inspector. Repeat in fullscreen and confirm the Exit control remains reachable by scrolling.
- Open event editing and response dialogs with the on-screen keyboard visible. Check scrolling, close buttons, text size, and the phone's safe areas.
- Use VoiceOver or another screen reader to check the table, column headers, labeled inputs, and call actions. Check print preview separately.

The automated card check verifies field names, table roles, editing, saved values,
and row identity across filters. Actual device rendering still needs the browser
review above.

- Check desktop fullscreen at 1440×900 and 1280×720: the page should fit the viewport while long lists scroll inside their panels. Use normal page scrolling on small screens.
- Attach multiple units through the + beside a dispatched unit. Each team must keep its own post while sharing response status, corrections and transport. Manually moving one unit must leave the others at their posts. Clinic arrival must place the whole group at Main Medical; a team attached after clinic arrival must appear there too. External transport arrival must preserve each unit's post. Check group clearing, detaching one unit, offline reload, and shared updates. The group must not allocate extra wheelchairs.

- In Map view and fullscreen, open Add units / posts and verify Add post is visible and functional.
- Verify + opens the colored unit dropdown without a modal, unavailable units cannot be selected, and the minus beside an attached team frees only that team. Test keyboard search and Escape in fullscreen.
- Verify transport and early wheelchair clearing use anchored dropdowns. Cancel must leave records and inventory unchanged. Resource tasks are yellow; transport is orange.
- With zero wheelchair stock, choose Wheelchair in the transport dropdown and click Set up wheelchair tracking. Setup must stay open with the clinic count focused. Save counts, reopen transport, and select a chair. Saving setup must not start transport by itself.
- Open the ? beside Units in normal and fullscreen views. It must explain posting locations, attached teams, clinic arrival, and clearing. Escape must close the help and keep fullscreen active.
- Select a cleared team and use the gray Out of service button beside Start meal break. It must remove the unit from the board, map and unit list, keep its past call records, and stay removed after reload. Units with active responses or resource tasks and read-only users cannot use this action. Check both themes and button wrapping in the sidebar.
