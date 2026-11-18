BioForge — Code Manifesto & Engineering Guidelines
Status: Mandatory Engineering Specification
Last Updated: October 12, 2026 (layout note added 2026-10-18)

**Layout note (2026-10-18, the docs sweep).** Since this spec was
written, the source has been reorganized (2026-10-17) into domain
folders under `src/game/` — creatures, engine, flora, items,
knowledge, quests, structures, world — with the platform layer at
the root (saveSystem, multiplayer, zoneSync, cloudSaves,
cloudWords). Two standing pins govern future change: **types stay
whole** (`src/types/game.ts` is one canonical registry, never
split by domain), and **App.tsx is never refactored as a campaign**
— any landing that touches it leaves it smaller, its edits wiring
rather than logic. New modules are born as their own files in
their domain folder. The incident lessons a maintainer needs
(frozen closures, heal loops, light pooling) live in
ReadMeFiles/ENGINEERING_NOTES.md.
Universal Laws — every language, every platform
Pinned by Adam, 2026-11-18. These five laws stand above the
tenets below and above every manifesto in the family: they hold
in GDScript, TypeScript, or anything else, on any platform. The
tenets under them are each repo's own scar tissue; these are the
constitution the scar tissue hangs on.

1. No else. Guard clauses, early returns, flat flow. Every
   condition states the case it handles, never "the other one."
2. KISS. The simplest thing that works. Cleverness is a cost,
   not a flex; a reader should never need to be smart to follow
   the code, only attentive.
3. Separation of concerns. Each module owns one concern.
   Coordinators wire — refs, listeners, sync calls, composition —
   and do not compute; logic lives in the module that owns it.
4. DRY. One canonical home for every rule, number, and shape.
   A second copy is not a convenience; it is a bug waiting for
   a date.
5. Comments carry the why. Intent, provenance, status —
   never a restatement of what the code plainly says.

In this repo: law 1 is Tenet 1 below, in its founding form.

Scope: All Code Generation, Features, Refactoring, and Architecture
This document defines the strict architectural, style, and performance rules governing all code contributions and refactors in the BioForge codebase. Every developer, agent, and reviewer must adhere strictly to these 10 tenets:

1. Guard Clauses, Fail-Fast Flow & Zero 'else' / 'else if'
STRICT RULE: Avoid using else or else if blocks entirely across all code. Use guard clauses, early returns, and discrete, independent if checks to keep code completely flat at depth 0.
Prohibition: Absolutely no else blocks, else if chains, deep nesting, or pyramidal control flow.
Pattern:
  // PREFERRED (Flat, early return, zero 'else' or 'else if'):
  function processAction(action: ActionType, isPaused: boolean) {
    if (isPaused) return;
    if (!action) return;

    if (action === 'harvest') {
      executeHarvest();
      return;
    }

    if (action === 'scan') {
      executeScan();
      return;
    }

    executeDefault();
  }

  // REJECTED (Forbidden use of else / else if):
  function processAction(action: ActionType, isPaused: boolean) {
    if (!isPaused) {
      if (action === 'harvest') {
        executeHarvest();
      } else if (action === 'scan') {
        executeScan();
      } else {
        executeDefault();
      }
    }
  }

2. Functional Style Over Imperative Loops
Rule: Prefer declarative transformations using .map(), .filter(), .reduce(), .find(), .some(), and .every() instead of imperative for, for...in, or while index loops.
Pattern:
  // PREFERRED:
  const ripeFlora = floraList.filter((f) => f.harvestReady);
  const totalBioPellets = droppedItems
    .filter((item) => item.itemId === 'bio_pellet')
    .reduce((acc, item) => acc + item.count, 0);

  // REJECTED:
  let total = 0;
  for (let i = 0; i < droppedItems.length; i++) {
    if (droppedItems[i].itemId === 'bio_pellet') {
      total += droppedItems[i].count;
    }
  }

3. Memoization & Render-Loop Performance
Rule: Cache and memoize expensive computations, spatial queries, noise generation, and procedural Three.js geometry allocations.
Prohibition: Never instantiate geometries, materials, or allocate heavy objects inside the 60fps render/animation loop (requestAnimationFrame). Pre-allocate reusable scratch vectors (THREE.Vector3), matrices, and raycaster targets.
Pattern:
  // Scratch vector allocated once at module scope
  const SCRATCH_VEC3 = new THREE.Vector3();

  function updateEntityTransform(mesh: THREE.Object3D, x: number, z: number) {
    SCRATCH_VEC3.set(x, 0, z);
    mesh.position.copy(SCRATCH_VEC3);
  }

4. Single-Purpose & Decoupled Architecture
Rule: Each function, class, and component must have exactly one clearly defined responsibility.
Decoupling Boundaries:
Pure Game State: Kept as pristine serializable data objects (e.g. FloraEntity, StructureEntity, PlayerState).
Render Layer: Three.js scene graphs, shaders, and meshes only consume state snapshots; they never hold authoritative gameplay state.
Networking Layer: P2P WebRTC / BroadcastChannel protocols communicate independent of UI rendering.
Module Length: Keep files concise and modularized across logical sub-domains.

5. Explicit Dependencies & Pure Ingestion
Rule: Pass all dependencies, configurations, and state references explicitly as typed function arguments or hook props.
Prohibition: Avoid hidden module-level mutable variables, ambient implicit globals, or unexpected side-effects across module boundaries.

6. Event-Driven Pub/Sub Communication
Rule: Utilize a lightweight, strongly-typed pub/sub event bus to notify downstream subsystems (UI modals, Web Audio sound engine, particle FX, network sync) of in-game actions.
Benefit: Decouples core gameplay logic from audio triggers, HUD toasts, and multiplayer broadcasting so features can be extended without touching existing handlers.
Pattern:
  // Dispatch event from core system:
  gameEvents.emit('flora:harvested', { flora, yields: [{ id: 'resin_sap', count: 3 }] });

  // Independent subscribers react cleanly:
  // - soundEngine plays harvest sound
  // - UI displays notification toast
  // - multiplayerManager broadcasts to peers

7. Memory Management & Strict Resource Disposal
Rule: Always explicitly call .dispose() on Three.js geometries, materials, and textures when meshes, structures, or visual effects are removed or replaced.
Listeners & Timers: Clean up all addEventListener, requestAnimationFrame, setInterval, and data channel subscriptions inside component unmount / teardown routines.
Pattern:
  function destroyStructureMesh(group: THREE.Group, scene: THREE.Scene) {
    scene.remove(group);
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((mat) => mat.dispose());
        } else {
          child.material.dispose();
        }
      }
    });
  }

8. Modular Domain Separation & Thin Coordinators
Rule: Do not store all gameplay domain state inside a monolithic root component. Logically separate distinct domains into dedicated, testable hooks/modules (e.g., useInventory, useWorldEntities, usePlayerState, useInteractions).
Role of App.tsx: The top-level App.tsx must remain a thin coordinator responsible solely for wiring decoupled subsystems, event subscriptions, and high-level layout composition.
Prohibition: Do not bundle raw inventory math, creature AI update routines, and world entity seeding together in the view layer.

9. Strict Type Safety & Zero Duck-Typing
Rule: All types, entity shapes, events, and parameters must be explicitly typed with zero ambiguity.
Prohibition: Absolutely no any, unchecked unknown, loose duck-typing, or dynamic shape assumptions.
Requirements:
Use Discriminated Unions for polymorphic targets (e.g., InteractionTarget = { type: 'flora'; entity: FloraEntity } | { type: 'fauna'; entity: FaunaEntity } | ...).
Ensure exhaustive type checks using never in switch statements where applicable.
Use strictly bounded key sets (e.g. Record<ItemId, number>) instead of generic string-indexed maps where domain keys are finite.
Define explicit return types for domain services, hooks, and event handlers.

10. Named Constants Over Magic Numbers
STRICT RULE: No hard-coded numeric literals in gameplay, rendering, or networking logic. Every number that carries domain meaning — radii, timers, rates, costs, speeds, thresholds, counts — must be declared exactly once as a named, typed constant at module scope or in a shared constants module, and referenced by name everywhere.
Naming: SCREAMING_SNAKE_CASE, descriptive of what the number means, not where it is used (e.g. IRIS_DOOR_TRIGGER_RADIUS, not DOOR_NUM).
Rationale: A bare 2.5 cannot be searched, cannot be tuned in one place, and silently drifts when the same value is copy-pasted into a second check. A named constant is a single source of truth.
Exemption: Pure arithmetic identity/index values (0, 1) in loop counters, array indices, and trivial increments are acceptable bare. Everything with domain meaning gets a name.
Pattern:
  // PREFERRED (declared once, named, one place to tune):
  const IRIS_DOOR_TRIGGER_RADIUS = 2.5;

  function updateIrisDoorsProximity(playerX: number, playerZ: number) {
    const dist = Math.hypot(playerX - entity.worldX, playerZ - entity.worldZ);
    const isNearby = dist < IRIS_DOOR_TRIGGER_RADIUS;
  }

  // REJECTED (magic number — what is 2.5? missed in the second copy):
  function updateIrisDoorsProximity(playerX: number, playerZ: number) {
    const dist = Math.hypot(playerX - entity.worldX, playerZ - entity.worldZ);
    const isNearby = dist < 2.5;
  }

Verification & Compliance
All pull requests, agent tasks, and automated refactors must verify compliance against these 10 rules prior to merging.