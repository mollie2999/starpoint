// Ported/adapted from NekoWeeb19/globalpoint (GPL-3.0) — src/nya/coop.ts
// Co-op rooms (in memory) and the player's data for them (src/lib/coop.ts has the pure parts).

import os from "os";
import playerRankData from "../../assets/player_rank.json";
import questElements from "../../assets/quest_elements.json";
import {
    getPlayerCharacterManaNodesSync,
    getPlayerCharacterSync,
    getPlayerCharactersSync,
    getPlayerEquipmentSync,
    getPlayerPartyGroupListSync,
    getPlayerSync,
} from "../data/wdfpData";
import { PartyCategory } from "../data/types";
import {
    CoopCharacter,
    CoopParty,
    CoopPlayerInfo,
    ManaNodeFormat,
    SavedParty,
    newRoomNumber,
    partyGroupSlot,
    pickPartnerParties,
} from "./coop";

interface RankEntry {
    rank: number;
    stamina: number;
    total_rp: number;
    stamina_heal_time_decrease_rate: number;
}

const ranks = playerRankData as RankEntry[];

export function getRankByPt(rankPoint: number): RankEntry {
    let best = ranks[0];
    for (const entry of ranks) {
        if (entry.total_rp <= rankPoint) best = entry;
        else break;
    }
    return best;
}

const ELEMENT_TABLES: Record<number, string> = {
    1: "main_quest",
    2: "boss_battle_quest",
    4: "ex_quest",
    7: "advent_event_quest",
    8: "advent_event_quest",
    10: "story_event_single_quest",
    13: "challenge_dungeon_event_quest",
    18: "world_story_event_quest",
    19: "world_story_event_boss_battle_quest",
    20: "tower_dungeon_event_quest",
    21: "expert_single_event_quest",
    26: "hard_multi_event_quest",
};

function questElement(category: number, questId: number): number | undefined {
    const key = ELEMENT_TABLES[category];
    if (!key) return undefined;
    const table = (questElements as Record<string, Record<string, number>>)[key];
    return table?.[String(questId)];
}

export interface CoopRoom {
    roomNumber: string;
    hostViewerId: number;
    hostPlayerId: number;
    category: number;
    questId: number;
    partyId: number;
    /** 2 waiting for the host, 1 ready (in the room), 4 in battle. */
    state: number;
    hostEntryTime: number;
    roomSequence: number;
    /** The member entries sent to the game (host first, then COM partners). */
    mates: any[];
    hostConnectionId: string | null;
    battleReady: Set<string>;
    battleStarted: boolean;
}

const rooms = new Map<string, CoopRoom>();
let roomSequence = 16_000_000;

export const getCoopRoom = (roomNumber: string): CoopRoom | undefined => rooms.get(String(roomNumber));

/** The room a host already has (one at a time here). */
export const getHostRoom = (viewerId: number): CoopRoom | undefined =>
    [...rooms.values()].find((r) => r.hostViewerId === viewerId);

export function createCoopRoom(
    hostViewerId: number,
    hostPlayerId: number,
    category: number,
    questId: number,
    partyId: number,
): CoopRoom {
    for (const room of [...rooms.values()]) {
        if (room.hostViewerId === hostViewerId) rooms.delete(room.roomNumber);
    }
    const room: CoopRoom = {
        roomNumber: newRoomNumber((number) => rooms.has(number)),
        hostViewerId,
        hostPlayerId,
        category,
        questId,
        partyId,
        state: 2,
        hostEntryTime: Math.floor(Date.now() / 1000),
        roomSequence: ++roomSequence,
        mates: [],
        hostConnectionId: null,
        battleReady: new Set(),
        battleStarted: false,
    };
    rooms.set(room.roomNumber, room);
    console.log(
        `[coop] Room ${room.roomNumber} created by viewer ${hostViewerId} (category ${category}, quest ${questId}, party ${partyId}).`,
    );
    return room;
}

export function deleteCoopRoom(roomNumber: string): boolean {
    const deleted = rooms.delete(String(roomNumber));
    if (deleted) console.log(`[coop] Room ${roomNumber} closed.`);
    return deleted;
}

/** The session party's mana node format: a list on the global client (override with COOP_MANA_NODE_FORMAT=map). */
export const coopManaNodeFormat = (): ManaNodeFormat =>
    process.env.COOP_MANA_NODE_FORMAT === "map" ? "map" : "list";

/** The battle connection's TCP port (COOP_PORT, default 18888 as on global). */
export const coopPort = (): number => {
    const port = Number(process.env.COOP_PORT);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : 18888;
};

/**
 * Seconds after Recruit (share_room) before the game asks /summon for COM partners
 * (COOP_SUMMON_SECONDS, default 10).
 */
export const coopSummonSeconds = (): number => {
    const seconds = Number(process.env.COOP_SUMMON_SECONDS);
    return Number.isInteger(seconds) && seconds >= 0 && seconds <= 3600 ? seconds : 10;
};

/**
 * Address sent to the game for the co-op TCP battle server:
 * COOP_HOST if set; else the request's Host (IPv4 or FQDN like dns.worldfp.com / localhost);
 * else this host's first non-internal IPv4 address.
 */
export function coopHost(requestHost?: string): string {
    const configured = process.env.COOP_HOST?.trim();
    if (configured) return configured;
    const hostname = (requestHost ?? "").replace(/:\d+$/, "").trim();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return hostname;
    if (hostname && (hostname.includes(".") || hostname === "localhost") && /^[a-zA-Z0-9.-]+$/.test(hostname)) {
        return hostname;
    }
    return lanAddresses()[0] ?? "127.0.0.1";
}

/** This machine's local network (LAN) IPv4 addresses, usual home ranges first. */
export function lanAddresses(): string[] {
    const candidates: string[] = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const address of list ?? []) {
            if (address.family === "IPv4" && !address.internal) candidates.push(address.address);
        }
    }
    const rank = (a: string) => (a.startsWith("192.168.") ? 0 : a.startsWith("10.") ? 1 : 2);
    return candidates.sort((a, b) => rank(a) - rank(b));
}

export function coopPlayerInfo(playerId: number, viewerId: number): CoopPlayerInfo | null {
    const player = getPlayerSync(playerId);
    if (player === null) return null;
    return {
        viewerId,
        name: player.name,
        rank: getRankByPt(player.rankPoint)?.rank ?? 1,
        degreeId: player.degreeId || 1,
        mainCharacterId: player.leaderCharacterId,
    };
}

function coopCharacter(playerId: number, characterId: number | null): CoopCharacter | null {
    if (!characterId) return null;
    const character = getPlayerCharacterSync(playerId, characterId);
    if (character === null) return null;
    return {
        id: characterId,
        evolutionLevel: character.evolutionLevel,
        exp: character.exp,
        overLimitStep: character.overLimitStep,
        manaNodeIds: getPlayerCharacterManaNodesSync(playerId, characterId),
        ...(character.exBoost ? { exBoost: character.exBoost } : {}),
    };
}

/** A saved party with its units and armaments looked up, or null when the party doesn't exist. */
export function loadCoopParty(playerId: number, partyId: number): CoopParty | null {
    if (partyGroupSlot(partyId) === null) return null;
    const party = Object.values(getPlayerPartyGroupListSync(playerId, PartyCategory.NORMAL))
        .map((group) => group.list[String(partyId)])
        .find((found) => found !== undefined);
    if (!party) return null;
    return {
        characters: party.characterIds.map((id) => coopCharacter(playerId, id)),
        unisonCharacters: party.unisonCharacterIds.map((id) => coopCharacter(playerId, id)),
        equipments: party.equipmentIds.map((id) => {
            if (!id) return null;
            const equipment = getPlayerEquipmentSync(playerId, id);
            return equipment === null
                ? null
                : { id, level: equipment.level, enhancementLevel: equipment.enhancementLevel };
        }),
        abilitySoulIds: [...party.abilitySoulIds],
    };
}

/** All the player's saved (normal) parties, for choosing COM partners. */
export function savedParties(playerId: number): SavedParty[] {
    const out: SavedParty[] = [];
    for (const group of Object.values(getPlayerPartyGroupListSync(playerId, PartyCategory.NORMAL))) {
        for (const [slot, party] of Object.entries(group.list)) {
            const partyId = Number(slot);
            const strength = party.characterIds.reduce(
                (total: number, id) => total + (id ? getPlayerCharacterSync(playerId, id)?.exp ?? 0 : 0),
                0,
            );
            out.push({ partyId, name: party.name ?? "", characterIds: party.characterIds, strength });
        }
    }
    return out;
}

/** A party of the player's most built-up units (by EXP): fallback when no saved party can be used. */
export function strongestUnitsParty(playerId: number): CoopParty | null {
    const ids = Object.entries(getPlayerCharactersSync(playerId))
        .sort(([, a], [, b]) => (b.exp ?? 0) - (a.exp ?? 0))
        .map(([id]) => Number(id));
    if (ids.length === 0) return null;
    const pick = (from: number) =>
        [0, 1, 2].map((i) => (ids[from + i] === undefined ? null : coopCharacter(playerId, ids[from + i])));
    return {
        characters: pick(0),
        unisonCharacters: pick(3),
        equipments: [null, null, null],
        abilitySoulIds: [null, null, null],
    };
}

/** Always returns two partner parties so the room can start even on brand-new saves. */
export function roomPartnerParties(room: CoopRoom): { partyId: number; party: CoopParty }[] {
    return partnerParties(room.hostPlayerId, room.partyId, questElement(room.category, room.questId));
}

export function partnerParties(
    playerId: number,
    currentPartyId: number,
    stageElement?: number,
): { partyId: number; party: CoopParty }[] {
    const saved = savedParties(playerId);
    const load = (partyId: number) => ({ partyId, party: loadCoopParty(playerId, partyId) });
    const loaded = (p: { partyId: number; party: CoopParty | null }): p is { partyId: number; party: CoopParty } =>
        p.party !== null && p.party.characters.some((c) => c !== null);

    const partners = pickPartnerParties(saved, currentPartyId, stageElement).map(load).filter(loaded);
    if (partners.length >= 2) return partners;

    const others = saved
        .filter((p) => p.partyId !== currentPartyId && !partners.some((q) => q.partyId === p.partyId))
        .sort((a, b) => b.strength - a.strength || a.partyId - b.partyId)
        .map((p) => load(p.partyId))
        .filter(loaded);
    const current = [load(currentPartyId)].filter(loaded);
    const strongest = strongestUnitsParty(playerId);
    const fill = [...others, ...current, ...(strongest ? [{ partyId: 0, party: strongest }] : [])];
    for (let i = 0; partners.length < 2 && fill.length > 0; i++) {
        partners.push(fill[Math.min(i, fill.length - 1)]);
    }
    return partners;
}
