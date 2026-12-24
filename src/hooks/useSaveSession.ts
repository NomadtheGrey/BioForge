/**
 * BioForge Save Session Domain Hook
 * Extracted from App.tsx (2026-10-15, the seam-by-seam refactor —
 * seam 3 of 6, a pure move: no behavior changes).
 *
 * Owns the save session: the boot gate (hasStarted) and the start
 * screen's library, which save is attached (currentSaveRef), the
 * latest-state mirror snapshots are assembled from, saveNow +
 * autosave + pagehide, and the library verbs (apply / select /
 * create / delete / manual save). A session with no save attached
 * (start screen, co-op guest) simply never writes.
 *
 * The debug-kit stash arrives through a LAZY getter: the debug
 * hook is called further down App's body than this one, and
 * saveNow only reads the stash when a save actually happens
 * (post-mount). Zone/instance state arrives as the refs and verbs
 * of the travel and instances hooks, which are called above.
 */

import { useRef, useState, useCallback, useEffect } from 'react';
import type { HudLayoutState } from './useHudLayout';
import type { BioForgeThreeEngine } from '../game/engine/threeEngine';
import {
  AUTOSAVE_INTERVAL_MS, listSaveMetadata, deleteSavedGame, buildSavedGame,
  createSaveMetadata, loadSavedGame, storeSavedGame,
  type GameDifficulty, type SaveMetadata, type SavedGameRecord, type WorldSnapshot,
} from '../game/saveSystem';
import { storedPassphrase, cloudPutSave, noteCloudSyncSuccess } from '../game/cloudSaves';
import type { FieldNotesState } from '../game/knowledge/fieldNotesBook';
import { EMPTY_ASKS_BACK, type AsksBackState } from '../game/quests/asksBackState';
import {
  migrateBulwark,
  shieldGrowthFromLegacy,
  type ShieldGraftId,
  type ShieldGrowthMap,
} from '../game/creatures/shields';
// THE WORLD ASKS BACK, S4: the save-load restore runs the same
// consequence apply path as zone travel (load mode — removals +
// settled individuals, never abundance on player-shaped lists).
import { applyZoneConsequences } from '../game/quests/asksBack/applyConsequences';
import { removedSet, settledIn, applySettledMoves } from '../game/quests/asksBack/zoneState';
import {
  resolveImmigration,
  censusFromFauna,
  absenceSpannedShower,
  isGrowingSeason,
  type ImmigrationDonor,
} from '../game/creatures/immigration';
import { wildPressureFor } from '../game/world/worldGen';
import { biomeTier } from '../game/world/biomes';
import { skyDayFloat } from '../game/world/skyCalendar';
import { LANDFORM_EPOCH_MS } from '../game/world/terrain';
import { INITIAL_STRUCTURES } from './useWorldEntities';
import { SPAWN_ZONE, zoneKey, zoneBiomeAt, zoneVariantAt, zoneFaceAt, zoneHops } from '../game/world/zones';
import { generateSeededWorld } from '../game/world/worldGen';
import { setSkyWorld } from '../game/world/skyCalendar';
import { multiplayerManager } from '../game/multiplayer';
/**
 * S6 Movable Vaults: the autosave projection reads the live carry and
 * stamps a projected copy via the pure helper — the save record itself
 * is never mutated in place (buildWorldSnapshot returns LIVE refs).
 */
import { projectCarryForSave, type CarryState } from '../game/structures/movableVaults';
import type { InstanceState } from './useInstances';
import type { ZoneCoords } from '../game/world/zones';
import type {
  CodexEntry, DroppedItemEntity, FaunaEntity, FloraEntity, GameNotification,
  ItemId, PlayerState, QuestProgressState, StructureEntity,
} from '../types/game';

// The inventory is a counted map (item id -> how many), not a list.
export type InventoryMap = Record<ItemId, number>;

export interface SaveSessionDeps {
  engineRef: { current: BioForgeThreeEngine | null };
  playerPosRef: { current: { x: number; z: number; rotation: number } };
  instanceRef: { current: InstanceState };
  playerZoneRef: { current: ZoneCoords };
  setPlayerZone: (zone: ZoneCoords) => void;
  visitedZonesRef: { current: Map<string, WorldSnapshot> };
  worldSeedRef: { current: string };
  setSessionSeed: (seed: string) => void;
  cavePlantingsRef: { current: Record<string, FloraEntity[]> };
  resetInstanceState: () => void;
  // The latest-state mirror's ingredients, as values (refreshed each
  // render, exactly as App's own mirror was).
  floraList: FloraEntity[];
  faunaList: FaunaEntity[];
  structuresList: StructureEntity[];
  droppedItems: DroppedItemEntity[];
  inventory: InventoryMap;
  playerState: PlayerState;
  codexList: CodexEntry[];
  fieldNotesState: FieldNotesState;
  dayNightCycle: number;
  restoreInventory: (saved: InventoryMap) => void;
  restorePlayerState: (state: PlayerState) => void;
  setCodexList: (list: CodexEntry[]) => void;
  setFieldNotesState: (state: FieldNotesState) => void;
  setDayNightCycle: (value: number) => void;
  setQuestProgress: (progress: QuestProgressState) => void;
  replaceWorld: (world: WorldSnapshot) => void;
  enterFullscreenOnTouch: () => void;
  postNotification: (title: string, message: string, type?: GameNotification['type'], iconColor?: string) => void;
  /** LAZY: the debug kit's stash ref itself (saveNow reads the
   *  stashed pouch; apply/create CLEAR the swap by nulling it). */
  getDebugStashRef: () => { current: InventoryMap | null };
  captureCavePlantings: (key: string) => void;
  plantingsKey: (instanceId: string, depth: number) => string;
  /** The World Asks Back (2026-10-16): the saga event ledger,
   *  saved under the save record's `asksBack` key. */
  asksBackState: AsksBackState;
  setAsksBackState: (state: AsksBackState) => void;
  /** The shields' own growth records (Adam's relocation,
   *  2026-10-17), saved under the record's `shieldGrowth` key. */
  shieldGrowth: ShieldGrowthMap;
  setShieldGrowth: (growth: ShieldGrowthMap) => void;
  /** The HUD arrangement (Adam, 2026-10-18), saved under the
   *  record's `hudLayout` key: App owns useHudLayout (hoisted)
   *  and passes its state + hydrate in the shieldGrowth shape. */
  hudLayout: HudLayoutState;
  setHudLayout: (layout: HudLayoutState) => void;
  /**
   * S6 Movable Vaults: LAZY carry getter (the save timer's idiom —
   * saveNow reads the live carry at save time). The projection writes
   * a COPY of the carried entity into the SAVED current zone at the
   * player's feet; the carry state itself is NEVER persisted and the
   * save format does not change (SAVE_FORMAT_VERSION stays 1).
   */
  getCarryRef: () => { current: CarryState | null };
  /** S6: facing-derived rotation for the projected copy (Adam's pin). */
  getPlacementRotation: () => number;
}

export function useSaveSession(deps: SaveSessionDeps) {
  const {
    engineRef, playerPosRef, instanceRef,
    playerZoneRef, setPlayerZone, visitedZonesRef, worldSeedRef, setSessionSeed,
    cavePlantingsRef, resetInstanceState,
    floraList, faunaList, structuresList, droppedItems,
    inventory, playerState, codexList, fieldNotesState, asksBackState, shieldGrowth, hudLayout, dayNightCycle,
    restoreInventory, restorePlayerState, setCodexList, setFieldNotesState, setAsksBackState, setShieldGrowth, setHudLayout, setDayNightCycle, setQuestProgress,
    replaceWorld, enterFullscreenOnTouch, postNotification, getDebugStashRef,
    captureCavePlantings, plantingsKey,
    getCarryRef, getPlacementRotation,
  } = deps;

    // --------------------------------------------------------------------------
    // Save System — start gate, snapshots, autosave
  // --------------------------------------------------------------------------
  // hasStarted is the boot gate: the start screen stays up until the
  // player picks a saved world, starts a new one, or takes the co-op door.
  const [hasStarted, setHasStarted] = useState(false);

  // The library shown on the start screen (metadata only — worlds load on
  // demand when one is picked).
  const [saveList, setSaveList] = useState<SaveMetadata[]>([]);

  // Which save the current session belongs to. A ref, not state: the
  // autosave timer and pagehide handler must always see the latest value
  // without re-subscribing. Null means "no save attached" — the start
  // screen is still up, or this is a co-op guest session.
  const currentSaveRef = useRef<SaveMetadata | null>(null);


  // A mirror of every state slice a save needs, refreshed each render.
  // Timers and network callbacks read from here so they never act on
  // stale closures. (The engine loop keeps its own per-list refs; this
  // one exists purely for save/snapshot assembly.)
  const latestStateRef = useRef({
    floraList, faunaList, structuresList, droppedItems,
    inventory, playerState, codexList, fieldNotesState, asksBackState, shieldGrowth, hudLayout, dayNightCycle,
  });
  useEffect(() => {
    latestStateRef.current = {
      floraList, faunaList, structuresList, droppedItems,
      inventory, playerState, codexList, fieldNotesState, asksBackState, shieldGrowth, hudLayout, dayNightCycle,
    };
  });

  // The world-only portion of current state (what world_sync sends and
  // what a save stores as its world). While the player is inside a
  // cavern, "the world" is the PARKED surface world: instances are
  // regenerated from their seed on entry and are never themselves
  // saved or synced — a guest joining a host who is underground gets
  // the surface, which is where they'll arrive.
  const buildWorldSnapshot = (): WorldSnapshot => {
    const inst = instanceRef.current;
    if (inst.kind !== 'surface') return inst.parked;
    const s = latestStateRef.current;
    return { flora: s.floraList, fauna: s.faunaList, structures: s.structuresList, drops: s.droppedItems };
  };


  // Player state for a save: the React state holds vitals and tool picks,
  // but the live position truth is playerPosRef (the game loop moves the
  // ref every tick) — so position is overlaid from the ref. Inside a
  // cavern, the saved position is the mouth's surface exit anchor: you
  // wake up OUTSIDE the cave you were exploring, on solid ground.
  const buildCurrentPlayerState = () => {
    const inst = instanceRef.current;
    if (inst.kind === 'ruin') {
      // Wake up OUTSIDE the ruin, at its landmark's exit anchor.
      const landmark = inst.parked.structures.find((s) => s.id === inst.landmarkId);
      const exitX = landmark?.ruin?.exitX ?? playerPosRef.current.x;
      const exitZ = landmark?.ruin?.exitZ ?? playerPosRef.current.z;
      return {
        ...latestStateRef.current.playerState,
        x: exitX,
        z: exitZ,
        rotation: landmark
          ? Math.atan2(exitX - landmark.worldX, exitZ - landmark.worldZ)
          : playerPosRef.current.rotation,
        level: 0,
      };
    }
    if (inst.kind === 'cavern') {
      const mouth = inst.parked.structures.find((s) => s.id === inst.mouthId);
      const exitX = mouth?.cave?.exitX ?? playerPosRef.current.x;
      const exitZ = mouth?.cave?.exitZ ?? playerPosRef.current.z;
      return {
        ...latestStateRef.current.playerState,
        x: exitX,
        z: exitZ,
        rotation: mouth
          ? Math.atan2(exitX - mouth.worldX, exitZ - mouth.worldZ)
          : playerPosRef.current.rotation,
        level: 0,
      };
    }
    return {
      ...latestStateRef.current.playerState,
      x: playerPosRef.current.x,
      z: playerPosRef.current.z,
      rotation: playerPosRef.current.rotation,
    };
  };

  // Writes the current session to its save slot. The two guard clauses
  // are the whole safety story: no save attached → nothing to write;
  // connected as a guest → the world belongs to the host, never save it.
  // `forceMirror` (manual save / pagehide / first save)
  // jumps the KV coalesce gate; plain callers (autosave
  // interval, zone travel) mirror at most once per
  // 5 minutes per world. The local record is written
  // every call, gate or no gate.
  const saveNow = useCallback((forceMirror = false): void => {
    const meta = currentSaveRef.current;
    if (!meta) return;
    if (multiplayerManager.isConnected && !multiplayerManager.isHost) return;
    const s = latestStateRef.current;
    // A save taken mid-delve: capture the cave's plantings first (the
    // snapshot itself still writes the parked surface world, so the
    // player wakes up outside — with their cave garden on record).
    if (instanceRef.current.kind === 'cavern') {
      captureCavePlantings(plantingsKey(instanceRef.current.instanceId, instanceRef.current.depth));
    }
    // While a debug-kit swap is active, the STASH is the pouch of
    // record — saves never see the kit (see toggleDebugKit).
    // buildCurrentPlayerState is hoisted so the S6 projection below can
    // place the carried vault at the same player feet the record uses.
    const playerForSave = buildCurrentPlayerState();
    const record = buildSavedGame(meta, buildWorldSnapshot(), getDebugStashRef().current ?? s.inventory, playerForSave, s.dayNightCycle, s.codexList, cavePlantingsRef.current, s.fieldNotesState, s.asksBackState, s.shieldGrowth, s.hudLayout);
    // Zone travel (2026-10-15): the record also carries every visited
    // zone's snapshot plus where the player is standing. The `world`
    // field above already holds the CURRENT zone's snapshot (the save
    // format's mirror rule); `zones` keeps the rest of the country.
    // buildWorldSnapshot covers the parked-surface case too — inside a
    // cave, the snapshot it returns IS the current zone's surface.
    record.zones = {
      ...Object.fromEntries(visitedZonesRef.current),
      [zoneKey(playerZoneRef.current.zx, playerZoneRef.current.zz)]: buildWorldSnapshot(),
    };
    // S6 MOVABLE VAULTS — autosave projection (Adam's catch): a save
    // NEVER interrupts a carry. If a vault is being carried when the
    // record is built, project the whole entity into the SAVED COPY of
    // the current zone at the player's feet. buildWorldSnapshot returns
    // LIVE refs, so BOTH record.world and record.zones[current] get
    // fresh objects with copied structure arrays — the live lists are
    // never mutated. The carry state itself is never persisted (no new
    // save key; SAVE_FORMAT_VERSION untouched); every autosave
    // re-projects from live truth, and on reload the vault stands
    // where the last save caught the player mid-carry.
    const carryForSave = getCarryRef().current;
    if (carryForSave) {
      const currentKey = zoneKey(playerZoneRef.current.zx, playerZoneRef.current.zz);
      const projected = projectCarryForSave(
        carryForSave,
        playerForSave.x,
        playerForSave.z,
        getPlacementRotation(),
      );
      record.world = { ...record.world, structures: [...record.world.structures, projected] };
      const currentZoneSnap = record.zones[currentKey] ?? { flora: [], fauna: [], structures: [], drops: [] };
      record.zones = {
        ...record.zones,
        [currentKey]: { ...currentZoneSnap, structures: [...currentZoneSnap.structures, projected] },
      };
    }
    record.currentZone = { ...playerZoneRef.current };
    // ONE LAW OF LIFE (2026-10-20): saving parks the zone you stand
    // in — its absence clock runs from this save until the restore
    // resolves it. Every other zone carries the parkedAt it was
    // parked with; the mirror rule keeps record.world and the
    // current zone's entry telling the same time.
    const lawKey = zoneKey(playerZoneRef.current.zx, playerZoneRef.current.zz);
    if (record.zones[lawKey]) {
      record.zones = {
        ...record.zones,
        [lawKey]: { ...record.zones[lawKey], parkedAt: record.savedAt },
      };
    }
    record.world = { ...record.world, parkedAt: record.savedAt };
    currentSaveRef.current = { ...meta, savedAt: record.savedAt };
    void storeSavedGame(record);
    // THE CLOUD MIRROR (phase 2c, 2026-10-18): saveNow is the
    // ONE funnel every local save passes through (autosave,
    // exit, manual, first save), so the mirror rides it: when
    // the player has turned cloud saves on, the same record
    // also goes up to the box. Fire-and-forget by law — the
    // local save is the master and never waits on, or fails
    // for, the mirror; a dead network is a quiet skip and the
    // next save carries the current record up. Guests never
    // reach here (no save attached = saveNow never builds a
    // record), so a guest's hands never touch the host's —
    // or their own — cloud.
    const cloudSecret = storedPassphrase();
    if (cloudSecret) {
      void cloudPutSave(cloudSecret, record, forceMirror).then((ok) => {
        if (ok) noteCloudSyncSuccess();
      });
    }
    // buildWorldSnapshot/buildCurrentPlayerState only read refs, so this
    // callback safely stays stable for the interval/pagehide effects.
  }, []);


  // Load the save library once at boot, for the start screen.
  useEffect(() => {
    void listSaveMetadata().then(setSaveList);
  }, []);

  // Autosave on an interval while a world is open.
  useEffect(() => {
    if (!hasStarted) return;
    const id = setInterval(() => saveNow(), AUTOSAVE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [hasStarted, saveNow]);

  // Save when the page goes away. `pagehide` is the reliable leave
  // signal — it fires on tab close and navigation, including mobile
  // browsers where beforeunload often never runs.
  useEffect(() => {
    // Pagehide forces the mirror (fire-and-forget, as
    // before; the gate must not strand the last save).
    const onPageHide = () => saveNow(true);
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [saveNow]);


  // The 2026-10-15 types pass, as an epoch: saves CREATED before it
  // played by the old gauntlet rules (see the migration in
  // applySavedGame). Midnight EDT on the day the pass landed.
  const GAUNTLET_TYPES_PASS_EPOCH_MS = Date.UTC(2026, 9, 15, 4, 0, 0);

  // Applies a loaded record to every state holder at once: world lists,
  // pouch, player (state AND the loop's position ref), codex, and clock.
    const applySavedGame = (record: SavedGameRecord): void => {
      resetInstanceState();
      // The world's per-cave plantings come back with it (older saves
      // have none — an empty record, every cave wild).
      cavePlantingsRef.current = record.cavePlantings ?? {};
      // Zone travel (2026-10-15): restore the visited-zones map and the
      // zone the player saved in. Pre-travel saves have neither field:
      // their world IS the spawn zone, and the map starts from it.
      const restoredZones = new Map<string, WorldSnapshot>(Object.entries(record.zones ?? {}));
      const restoredZone: ZoneCoords = record.currentZone ?? { zx: SPAWN_ZONE.zx, zz: SPAWN_ZONE.zz };
      if (!restoredZones.has(zoneKey(restoredZone.zx, restoredZone.zz))) {
        restoredZones.set(zoneKey(restoredZone.zx, restoredZone.zz), record.world);
      }
      // The Heart Tile (Adam, 2026-10-16): the spawn base's default
      // respawn point. Worlds saved before it existed have a plain
      // root floor at the heart cell — convert it in place (same id,
      // same cell; only the type changes) so every world wakes on
      // the tile. Idempotent: a world that has one is untouched.
      const spawnSnap = restoredZones.get(zoneKey(SPAWN_ZONE.zx, SPAWN_ZONE.zz));
      if (spawnSnap && !spawnSnap.structures.some((s) => s.type === 'heart_tile')) {
        const heartCell = spawnSnap.structures.find(
          (s) => s.type === 'root_tile_floor' && s.gridX === 0 && s.gridZ === 0,
        );
        if (heartCell) heartCell.type = 'heart_tile';
      }
      visitedZonesRef.current = restoredZones;
      playerZoneRef.current = restoredZone;
      setPlayerZone(restoredZone);
      worldSeedRef.current = record.worldSeed ?? '';
      setSessionSeed(record.worldSeed ?? '');
      // THE WORLD ASKS BACK, S4: the restored zone loads through the
      // same consequence apply path as travel (the world author only —
      // a guest's restored lists are their host's truth already). Load
      // mode: removals + settled individuals materialize; abundance
      // never scales a player-shaped snapshot.
      const restoredKey = zoneKey(restoredZone.zx, restoredZone.zz);
      const restoredSnap = restoredZones.get(restoredKey) ?? record.world;
      const isAuthor = !multiplayerManager.isConnected || multiplayerManager.isHost;
      // The saga record the restore works from — immigration's
      // settled migrations rewrite it below, and the rewritten
      // record is the one the session adopts at the end.
      let asksBackForRestore: AsksBackState = record.asksBack ?? EMPTY_ASKS_BACK;
      const appliedSnap = isAuthor
        ? applyZoneConsequences(
            { fauna: restoredSnap.fauna, flora: restoredSnap.flora },
            restoredZone.zx, restoredZone.zz,
            asksBackForRestore,
            'load',
          )
        : { fauna: restoredSnap.fauna, flora: restoredSnap.flora };
      let finalSnap: WorldSnapshot =
        appliedSnap.fauna !== restoredSnap.fauna || appliedSnap.flora !== restoredSnap.flora
          ? { ...restoredSnap, fauna: appliedSnap.fauna, flora: appliedSnap.flora }
          : restoredSnap;
      // ONE LAW OF LIFE (2026-10-20): the home zone's absence
      // resolves at the restore like any zone load — a week away
      // from the game is an absence too, and you should be able to
      // come home to a deer that wandered in. Author only, seeded
      // worlds only; the resolver consumes the parkedAt the save
      // stamped, so the same absence never earns twice.
      if (isAuthor && record.worldSeed) {
        const seed = record.worldSeed;
        const nowMs = Date.now();
        let homeCensus = finalSnap.census;
        let dealtCast: WorldSnapshot['fauna'] | undefined;
        const dealtLists = (): WorldSnapshot['fauna'] => {
          const gen = generateSeededWorld(seed, restoredZone.zx, restoredZone.zz, {
            landform: record.createdAt >= LANDFORM_EPOCH_MS,
          });
          return applyZoneConsequences({ fauna: gen.fauna, flora: gen.flora }, restoredZone.zx, restoredZone.zz, asksBackForRestore, 'generate').fauna;
        };
        if (!homeCensus) {
          dealtCast = dealtLists();
          homeCensus = censusFromFauna(dealtCast);
          finalSnap = { ...finalSnap, census: homeCensus };
        }
        const homeWild = finalSnap.fauna.filter((f) => !f.isTamed).length;
        const homeTotal = Object.values(homeCensus).reduce((a, b) => a + b, 0);
        if (homeWild === 0 && !dealtCast && homeTotal > 0) dealtCast = dealtLists();
        const donors: ImmigrationDonor[] = [];
        if (homeTotal > 0 && homeWild < 0.6 * homeTotal) {
          const adjacent: [number, number][] = [
            [restoredZone.zx + 1, restoredZone.zz],
            [restoredZone.zx - 1, restoredZone.zz],
            [restoredZone.zx, restoredZone.zz + 1],
            [restoredZone.zx, restoredZone.zz - 1],
          ];
          for (const [ax, az] of adjacent) {
            const key = zoneKey(ax, az);
            const snap = restoredZones.get(key);
            if (!snap) continue;
            let donorCensus = snap.census;
            if (!donorCensus) {
              const gen = generateSeededWorld(seed, ax, az, { landform: record.createdAt >= LANDFORM_EPOCH_MS });
              donorCensus = censusFromFauna(
                applyZoneConsequences({ fauna: gen.fauna, flora: gen.flora }, ax, az, asksBackForRestore, 'generate').fauna,
              );
              restoredZones.set(key, { ...snap, census: donorCensus });
            }
            donors.push({ key, zx: ax, zz: az, snapshot: restoredZones.get(key)!, census: donorCensus });
          }
        }
        const settledByDonor = new Map<string, readonly ReturnType<typeof settledIn>[number][]>();
        for (const donor of donors) settledByDonor.set(donor.key, settledIn(asksBackForRestore, donor.key));
        const pressure = wildPressureFor(biomeTier(zoneBiomeAt(seed, restoredZone.zx, restoredZone.zz)), zoneHops(restoredZone.zx, restoredZone.zz));
        const resolved = resolveImmigration({
          now: nowMs,
          worldSeed: seed,
          receiverKey: restoredKey,
          receiverZx: restoredZone.zx,
          receiverZz: restoredZone.zz,
          receiver: finalSnap,
          receiverCensus: homeCensus,
          receiverVariant: zoneVariantAt(seed, restoredZone.zx, restoredZone.zz)?.id,
          donors,
          removedHere: removedSet(asksBackForRestore, restoredKey),
          settledHere: settledIn(asksBackForRestore, restoredKey),
          settledByDonor,
          allowSettledMoves: true,
          dealtCast,
          showerSpanned:
            finalSnap.parkedAt !== undefined
              ? absenceSpannedShower(seed, record.createdAt, finalSnap.parkedAt, nowMs)
              : false,
          inGrowingSeason: isGrowingSeason(skyDayFloat(record.createdAt, nowMs)),
          nativeDmg: pressure.dmg,
          nativeAggro: pressure.aggro,
        });
        if (resolved.changed) {
          finalSnap = resolved.receiver;
          for (const [key, snap] of resolved.donorUpdates) restoredZones.set(key, snap);
          if (resolved.settledMoves.length > 0) {
            asksBackForRestore = applySettledMoves(asksBackForRestore, resolved.settledMoves);
          }
        }
      }
      if (finalSnap !== restoredSnap) {
        restoredZones.set(restoredKey, finalSnap);
      }
      replaceWorld(finalSnap);
      // Repaint the ground with the RESTORED zone's biome (pre-seed
      // saves pass null and keep the plain quadrant colors). This is
      // the only biome repaint on load — handleSelectSave used to do
      // it for the spawn zone before zones could be restored mid-map.
      engineRef.current?.setZoneBiome(record.worldSeed ? zoneBiomeAt(record.worldSeed, restoredZone.zx, restoredZone.zz) : null, record.worldSeed ? zoneFaceAt(record.worldSeed, restoredZone.zx, restoredZone.zz)?.tint ?? null : null, record.worldSeed && zoneFaceAt(record.worldSeed, restoredZone.zx, restoredZone.zz) ? { distanceMult: zoneFaceAt(record.worldSeed, restoredZone.zx, restoredZone.zz)!.lightDistanceMult, intensityMult: zoneFaceAt(record.worldSeed, restoredZone.zx, restoredZone.zz)!.lightIntensityMult } : null);
      // Gauntlet migration (types pass, 2026-10-15): the gauntlet is
      // issued equipment now, so every loaded world wears one — grant
      // it where an older save predates the starter kit. And fairness
      // for the old rules: before the pass, the ONLY way to hold a
      // gauntlet was to craft it for remote synthesis — a pre-pass
      // save holding one had paid for the graft's gift, so the graft
      // itself is granted. Post-pass saves can't false-trigger this:
      // their gauntlet is the starter, and createdAt says so.
      const migratedInventory = { ...record.inventory };
      if ((migratedInventory['field_synthesizer_gauntlet'] || 0) < 1) {
        migratedInventory['field_synthesizer_gauntlet'] = 1;
      }
      // The graft grant stands on its OWN condition (bug fix,
      // 2026-10-15): written as an else-if behind the gauntlet grant
      // above, it could only fire for a save that ALREADY held the
      // gauntlet item — but that item id is new in the pass, so no
      // pre-pass save ever held it, the gauntlet grant always fired
      // first, and the graft was never granted at all. The reported
      // symptom (Adam's daughter): the save wears a "Field
      // Synthesizer Gauntlet" in the pouch while field synthesis
      // stays locked and the graft recipe sits unlocked. The two
      // grants are independent facts; they are checked independently.
      if (
        record.createdAt < GAUNTLET_TYPES_PASS_EPOCH_MS &&
        (migratedInventory['gauntlet_synthesizer_upgrade'] || 0) < 1
      ) {
        migratedInventory['gauntlet_synthesizer_upgrade'] = 1;
      }
      getDebugStashRef().current = null;
      // THE BULWARK FOLD (Adam, 2026-10-17): saves written while
      // the Lodestone Bulwark was an item convert at load — the
      // item becomes a Fenback wearing the lodestone slot (and
      // the Bulwark's graft), its growth record folds with it,
      // and a held Bulwark becomes a held Fenback. The growth
      // map is computed here from its own key (or the legacy
      // playerState fold below) so the conversion sees it whole.
      const restoredGrowth: ShieldGrowthMap =
        record.shieldGrowth ??
        shieldGrowthFromLegacy(
          (record.playerState as { shieldGrafts?: Partial<Record<ItemId, ShieldGraftId | boolean>> }).shieldGrafts
        );
      const bulwarkFold = migrateBulwark(
        migratedInventory,
        restoredGrowth,
        record.playerState.heldItemId ?? null
      );
      restoreInventory(bulwarkFold.inventory);
      restorePlayerState(
        bulwarkFold.changed
          ? { ...record.playerState, heldItemId: bulwarkFold.heldItemId }
          : record.playerState
      );
      playerPosRef.current = {
        x: record.playerState.x,
        z: record.playerState.z,
        rotation: record.playerState.rotation,
      };
      setCodexList(record.codexList);
      setFieldNotesState(record.fieldNotes ?? { unlocked: [], witnessed: [] });
      // The World Asks Back: an old record lacks the key and lands
      // here with an empty memory — offers regenerate from seed +
      // day, so the fallback contradicts nothing.
      setAsksBackState(asksBackForRestore);
      // The shields' own growth (Adam, 2026-10-17): read its own
      // key on new records; on records from before the move, the
      // grafts still sit inside playerState — fold them into the
      // shields' records (legacy `true` reads as spikes) so no
      // grafted shield loses its graft. restorePlayerState has
      // already stripped the old field from the player.
      setShieldGrowth(bulwarkFold.growth);
      // The HUD arrangement (Adam, 2026-10-18): a record that
      // carries one applies it — the world remembers its own
      // furniture. A record without one leaves the device
      // arrangement standing (older saves; first visits).
      if (record.hudLayout) setHudLayout(record.hudLayout);
      setDayNightCycle(record.dayNightCycle);
      // Shelf 1 (sky phenomena): the restored world's clocks
      // include the sky calendar's — seed + creation day zero.
      setSkyWorld(record.worldSeed ?? '', record.createdAt);
    };

    const handleSelectSave = (id: string): void => {
      void loadSavedGame(id).then((record) => {
        if (!record) {
          postNotification('Save Unreadable', 'That world could not be loaded (missing, or written by an older format).', 'system', '#ef4444');
          return;
        }
        applySavedGame(record);
        enterFullscreenOnTouch();
        currentSaveRef.current = {
          id: record.id, name: record.name, difficulty: record.difficulty,
          worldSeed: record.worldSeed ?? '',
          createdAt: record.createdAt, savedAt: record.savedAt,
        };
        // (The biome repaint happens inside applySavedGame now — it
        // knows the zone the save was taken in.)
        setHasStarted(true);
        postNotification(
          'World Loaded',
          record.worldSeed ? `Welcome back to ${record.name} · Seed ${record.worldSeed}` : `Welcome back to ${record.name}.`,
          'system',
          '#10b981'
        );
      });
    };

    const handleCreateSave = (name: string, difficulty: GameDifficulty, worldSeed: string): void => {
      enterFullscreenOnTouch();
      resetInstanceState();
      cavePlantingsRef.current = {};
      getDebugStashRef().current = null;
      const meta = createSaveMetadata(name, difficulty, worldSeed);
      currentSaveRef.current = meta;
      // A new world starts the mini-quest chain fresh (2026-10-15):
      // nothing latched, the first quest tracked, the tracker HUD on
      // — the player can hide it from the quest list's checkbox [Q].
      setQuestProgress({ completedIds: [], trackedId: 'q_first_harvest', showHud: true });
      // The seed earns its keep: a new world's flora and fauna are GROWN
      // from it (seeded surface scatter — game/world/worldGen.ts) instead of
      // reusing the fixed hand-placed starter layout. Starter structures
      // (forge, floors, mound) stay fixed — they're the homestead, not
      // wilderness. Generate from meta.worldSeed: createSaveMetadata
      // guarantees a non-empty seed, and the world must match the seed
      // its save advertises.
      const generated = generateSeededWorld(meta.worldSeed, 0, 0, { landform: true });
      const spawnWorld: WorldSnapshot = {
        flora: generated.flora,
        fauna: generated.fauna,
        // Starter structures stay fixed (the homestead); world-grown
        // structures (v4: the spawn zone's cave mouth) join them here.
        structures: [...INITIAL_STRUCTURES, ...generated.structures],
        drops: [],
      };
      replaceWorld(spawnWorld);
      // Zone travel: a new world starts at home — the visited map
      // holds just the spawn zone (the very lists now live), the
      // player stands in it, and the session seed is this world's.
      visitedZonesRef.current = new Map([[zoneKey(SPAWN_ZONE.zx, SPAWN_ZONE.zz), spawnWorld]]);
      playerZoneRef.current = { zx: SPAWN_ZONE.zx, zz: SPAWN_ZONE.zz };
      setPlayerZone({ zx: SPAWN_ZONE.zx, zz: SPAWN_ZONE.zz });
      worldSeedRef.current = meta.worldSeed;
      // Shelf 1: a new world's sky clock starts at its birth
      // (the first save, moments later, persists createdAt —
      // the two anchors agree to within seconds, and the
      // calendar's phenomena run on day scales).
      setSkyWorld(meta.worldSeed, Date.now());
      setSessionSeed(meta.worldSeed);
      // The ground wears the spawn zone's biome tint (always meadow).
      engineRef.current?.setZoneBiome(zoneBiomeAt(meta.worldSeed, SPAWN_ZONE.zx, SPAWN_ZONE.zz));
      setHasStarted(true);
      // First save right away — but deferred a beat: saveNow reads
      // latestStateRef, which only syncs after the replaceWorld render
      // commits, so saving in this same tick would snapshot the PREVIOUS
      // world into the new save. Writing it now (50 ms later) means the
      // world exists in the library from minute one.
      // Forced mirror: a new world goes up at once.
      window.setTimeout(() => saveNow(true), 50);
      postNotification('New World Created', `${meta.name} · Seed ${meta.worldSeed} — grown from your seed. Autosaving as you play.`, 'system', '#10b981');
    };

    const handleDeleteSave = (id: string): void => {
      void deleteSavedGame(id)
        .then(() => listSaveMetadata())
        .then(setSaveList);
    };

    // A world brought down from the cloud (the start
    // screen's door, phase 2c): it lands as a NEW local
    // save under a fresh id — NEVER over an existing local
    // world (Adam's no-silent-overwrite law, both
    // directions). The record's insides key on zone
    // coordinates, not the save id, so a fresh id is a clean
    // re-birth; the player tidies duplicate names by hand.
    const handleImportCloudSave = (record: SavedGameRecord): void => {
      const landed: SavedGameRecord = {
        ...record,
        id: 'save_' + Math.random().toString(36).substring(2, 10),
      };
      void storeSavedGame(landed)
        .then(() => listSaveMetadata())
        .then(setSaveList);
    };



    const handleManualSave = (): void => {
      const meta = currentSaveRef.current;
      if (!meta) {
        postNotification('Nothing to Save', 'You are visiting as a co-op guest — there is no local world attached to this session.', 'system', '#f59e0b');
        return;
      }
      if (multiplayerManager.isConnected && !multiplayerManager.isHost) {
        postNotification('Guest Session', "You are playing in the host's world — only the host can save it.", 'system', '#f59e0b');
        return;
      }
      // Manual save forces the mirror up now (KV law).
      saveNow(true);
      postNotification('World Saved', `${meta.name} was saved just now.`, 'system', '#10b981');
    };

  return {
    hasStarted, setHasStarted, saveList, currentSaveRef, latestStateRef,
    buildWorldSnapshot, buildCurrentPlayerState, saveNow,
    applySavedGame, handleSelectSave, handleCreateSave, handleDeleteSave, handleImportCloudSave, handleManualSave,
  };
}
