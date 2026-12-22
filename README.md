# Driftboard

A shared whiteboard that keeps working offline and merges everyone's changes when the network comes back. The canvas engine and the sync layer are plain TypeScript, written from scratch; React draws the controls around them.

**[Live demo](https://bakshish123.github.io/driftboard/)**

![Two people on one board](docs/board.png)

## What to try

- Open the example board, then open the same link in a second tab and drag something.
- Turn off your network, keep drawing, and turn it back on.
- Change a shape's color while someone else moves it. Both changes stay.
- Put the mouse away: `N` then `Enter` adds a note, `Page Down` steps through shapes, arrow keys move them.
- [Open 5,000 shapes](https://bakshish123.github.io/driftboard/#/stress/5000) and pan around. The draw time is shown in the corner.

## How sync works

A board is a map of shapes, and each shape is a map of **last-writer-wins registers**: position, size, color, text and so on, each with a Lamport timestamp ([`core/src/doc.ts`](core/src/doc.ts)). Merging is commutative, associative and idempotent, so copies that have seen the same changes are identical, whatever order they came in and however often. That one property makes everything else simple:

- **Local first.** Edits apply immediately and are saved to IndexedDB. The network is never in the way.
- **Offline is a set, not a queue.** Unsent work is tracked as "which properties changed". Move a shape 300 times on a plane and one position is sent on landing.
- **Retrying is always safe.** A dropped acknowledgement means sending again, and the server recognizes that nothing changed.
- **An acknowledgement means stored.** Others see an edit at once; its author sees "Saved" only after the database write.
- **The server can forget.** Each stored copy has an epoch. If a server without a database restarts, returning browsers see a new epoch and send the board back.
- **Tabs sync directly** over `BroadcastChannel`, so a board is shared between tabs even with no server.

Stacking order uses fractional indexes, so bringing a shape forward writes one property instead of renumbering the rest ([`order.ts`](core/src/order.ts)).

**Undo is personal.** It writes the old values back as new edits, but skips anything someone else has changed since ([`history.ts`](web/src/sync/history.ts)).

## How the canvas stays fast

- A **quadtree** answers "what's on screen" and "what's under the pointer". The root doubles outwards, because the board has no edges ([`quadtree.ts`](web/src/engine/quadtree.ts)).
- The board and the overlay (selection, guides, other people's cursors) are **separate canvases**. Someone waving their cursor doesn't redraw 5,000 shapes.
- Text layout and pen curves are cached per shape, in `WeakMap`s keyed by an object that is replaced only when the shape changes.
- The engine never calls React. It publishes small signals, and each control subscribes to the one it shows.

Measured on a 2-core Linux VM without a GPU, Chrome, 1440 x 900:

| | |
| --- | --- |
| Main-thread draw, 5,000 shapes all visible | 3.1 ms |
| Frame time panning them | 17 ms median, 28 ms 95th percentile |
| Frame time zoomed in on the same board | 16.7 ms median, 17 ms 95th percentile |
| Lighthouse, desktop | 100 performance, 100 accessibility |

## Accessibility

A canvas is a blank rectangle to a screen reader. Here every action has a keyboard path, selection and edits are announced ("note “First”, 1 of 2"), and text is typed in a real text field. Both pages are scanned with axe in light and dark, on desktop and phone, in CI.

## Layout

```
core/     CRDT, fractional indexing, protocol and validation. Shared by browser and server.
web/      engine/ (canvas, no framework), sync/ (offline, undo, links), ui/ (React)
server/   Node, WebSockets, Postgres or memory
e2e/      Playwright, including two people going offline and a server being killed
```

## Trade-offs

- **Last writer wins per property.** If two people type in the same note at the same moment, one version survives. A sequence CRDT would merge the letters, at the cost of much more metadata. For short labels I chose simple.
- **Deleted shapes leave a small tombstone**, so undo and late edits behave. They are never collected.
- **One server process per board.** Scaling out would need boards pinned to instances, or shared fan-out.
- **The link is the key.** Board ids are random and unguessable, but there are no accounts, and anyone with a link can edit.

The server doesn't trust clients: every message is validated, rates and sizes are capped, other sites' origins are refused, and timestamps from the far future are rejected, because nobody could ever overwrite them.

## Run it

With Docker, including Postgres:

```sh
docker compose up --build   # http://localhost:8081
```

For development:

```sh
npm install
npm run dev                 # web on :5173, server on :8081
```

## Tests

```sh
npm test                    # add TEST_DATABASE_URL to include Postgres
npm run build && npm run e2e
```

The CRDT is tested by running 200 random schedules of edits with lost, repeated and reordered delivery, and checking that all copies end up identical. The quadtree is checked against brute force through 6,000 random operations.
