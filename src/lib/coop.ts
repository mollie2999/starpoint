// Ported/adapted from NekoWeeb19/globalpoint (GPL-3.0) — src/lib/coop.ts
// Co-op (multiplayer) battles played alone with COM partners: the pure parts.
//
// Two party formats exist and must not be mixed:
// - HTTP /summon (global shape): snake_case, mana_node_ids a list, plain null slots.
// - The battle connection's session party: camelCase equipment and cores, every slot
//   wrapped as an Option ([0, value] or [1] for empty), mana_node_ids a list on global.

export type Option<T> = readonly [0, T] | readonly [1];
const some = <T>(value: T): Option<T> => [0, value];
const none = <T>(): Option<T> => [1];

export interface CoopCharacter {
    id: number;
    evolutionLevel: number;
    exp: number;
    overLimitStep: number;
    manaNodeIds: number[];
    exBoost?: { statusId: number; abilityIdList: number[] };
}

export interface CoopEquipment {
    id: number;
    level: number;
    enhancementLevel: number;
}

/** A party with its units and armaments looked up (null for an empty slot or a missing unit). */
export interface CoopParty {
    characters: (CoopCharacter | null)[];
    unisonCharacters: (CoopCharacter | null)[];
    equipments: (CoopEquipment | null)[];
    abilitySoulIds: (number | null)[];
}

export type ManaNodeFormat = "map" | "list";

const three = <T>(list: (T | null | undefined)[]): (T | null)[] => [0, 1, 2].map((i) => list[i] ?? null);

function sessionCharacter(c: CoopCharacter | null, format: ManaNodeFormat): Option<object> {
    if (c === null) return none();
    return some({
        id: c.id,
        evolution_level: c.evolutionLevel,
        exp: c.exp,
        over_limit_step: c.overLimitStep,
        mana_node_ids: format === "list"
            ? [...c.manaNodeIds]
            : Object.fromEntries(c.manaNodeIds.map((id) => [String(id), 0])),
        ex_boost: c.exBoost && c.exBoost.abilityIdList.length > 0
            ? some({ ability_id_list: [...c.exBoost.abilityIdList], status_id: c.exBoost.statusId })
            : none(),
        illustration_settings: none(),
    });
}

/**
 * The party as the battle connection sends it (Welcome, Mates, Start), in the shape the global game
 * itself sends (its Enter message): camelCase equipments/abilitySoulIds + `options: null`, mana nodes as a list.
 */
export function sessionParty(party: CoopParty, format: ManaNodeFormat = "list") {
    return {
        equipments: three(party.equipments).map((e) =>
            e === null ? none() : some({ level: e.level, equipmentId: e.id, enhancementLevel: e.enhancementLevel }),
        ),
        abilitySoulIds: three(party.abilitySoulIds).map((id) => (id === null ? none() : some(id))),
        options: null,
        unison_characters: three(party.unisonCharacters).map((c) => sessionCharacter(c, format)),
        characters: three(party.characters).map((c) => sessionCharacter(c, format)),
    };
}

/** The party as HTTP /summon returns it (global shape). */
export function summonParty(party: CoopParty, format: ManaNodeFormat = "list") {
    const character = (c: CoopCharacter | null) =>
        c === null
            ? null
            : {
                id: c.id,
                mana_node_ids: format === "map"
                    ? Object.fromEntries(c.manaNodeIds.map((id) => [String(id), 0]))
                    : [...c.manaNodeIds],
                evolution_level: c.evolutionLevel,
                exp: c.exp,
                over_limit_step: c.overLimitStep,
            };
    return {
        characters: three(party.characters).map(character),
        unison_characters: three(party.unisonCharacters).map(character),
        equipments: three(party.equipments).map((e) =>
            e === null ? null : { equipment_id: e.id, level: e.level, enhancement_level: e.enhancementLevel },
        ),
        ability_soul_ids: three(party.abilitySoulIds),
    };
}

export interface CoopPlayerInfo {
    viewerId: number;
    name: string;
    rank: number;
    degreeId: number;
    mainCharacterId: number;
}

/**
 * A room member entry: the host, or a COM partner. Matches the exact fields the global game
 * sends for itself in Enter (`comId` is null for a player and 1/2 for COM partners).
 */
export function memberEntry(
    player: CoopPlayerInfo,
    party: CoopParty,
    connectionId: string,
    options: { comId?: number; name?: string; viewerId?: number; format?: ManaNodeFormat; entryTime: number; playerRoleKind?: number },
) {
    const isCom = options.comId !== undefined;
    return {
        party: sessionParty(party, options.format),
        viewerId: options.viewerId ?? player.viewerId,
        comId: isCom ? options.comId : null,
        autoSpeedLevel: 1,
        skillAbilityBehaviorMode: 1,
        autoplayMode: isCom,
        autoStart: false,
        rank: player.rank,
        playerRoleKind: options.playerRoleKind ?? (isCom ? 99 : 1),
        dashBehaviorMode: 1,
        allowHealFromOtherPlayers: true,
        autoskillMode: 1,
        entryTime: options.entryTime,
        connectionId,
        name: options.name ?? player.name,
        state: [0],
        degreeId: player.degreeId,
    };
}

/** A saved party, by its global id (1-120: group (id-1)/10+1, slot (id-1)%10+1). */
export interface SavedParty {
    partyId: number;
    name: string;
    characterIds: (number | null)[];
    /** Total EXP of its main units, to rank parties by how built-up they are. */
    strength: number;
}

const ELEMENT_WORDS: Record<string, number> = { fire: 0, water: 1, thunder: 2, lightning: 2, wind: 3, light: 4, dark: 5 };
const ELEMENT_CHARACTERS: Record<string, number> = { "火": 0, "水": 1, "雷": 2, "风": 3, "風": 3, "光": 4, "暗": 5 };

/** The element a party's name gives it (e.g. "Thunder NPC"), or undefined when ambiguous/missing. */
export function partyNameElement(name: string): number | undefined {
    const found = new Set<number>();
    for (const word of name.toLowerCase().split(/[^a-z]+/)) if (word in ELEMENT_WORDS) found.add(ELEMENT_WORDS[word]);
    for (const character of name) if (character in ELEMENT_CHARACTERS) found.add(ELEMENT_CHARACTERS[character]);
    return found.size === 1 ? [...found][0] : undefined;
}

/**
 * Picks two partner parties: parties named with "NPC" first (preferring the stage's element when known),
 * then the player's other strongest parties, never the active party unless there aren't enough others.
 */
export function pickPartnerParties(parties: SavedParty[], currentPartyId: number, stageElement?: number): number[] {
    const usable = parties.filter((p) => p.partyId !== currentPartyId && p.characterIds.some((id) => id !== null));
    const rank = (p: SavedParty) => {
        if (stageElement === undefined) return 0;
        const element = partyNameElement(p.name);
        return element === stageElement ? 0 : element === undefined ? 1 : 2;
    };
    const named = usable
        .filter((p) => p.name.toUpperCase().includes("NPC"))
        .map((p, order) => ({ p, order }))
        .sort((a, b) => rank(a.p) - rank(b.p) || a.order - b.order)
        .map((x) => x.p);
    const rest = usable
        .filter((p) => !named.includes(p))
        .sort((a, b) => b.strength - a.strength || a.partyId - b.partyId);
    const picked = [...named, ...rest].slice(0, 2).map((p) => p.partyId);
    while (picked.length < 2) picked.push(currentPartyId);
    return picked;
}

/** The global party id's group and slot. */
export function partyGroupSlot(partyId: number): { group: number; slot: number } | null {
    if (!Number.isInteger(partyId) || partyId < 1 || partyId > 120) return null;
    return { group: Math.floor((partyId - 1) / 10) + 1, slot: ((partyId - 1) % 10) + 1 };
}

/** A six-digit room number not already in use. */
export function newRoomNumber(inUse: (roomNumber: string) => boolean, random: () => number = Math.random): string {
    for (let i = 0; i < 1000; i++) {
        const number = String(100000 + Math.floor(random() * 900000));
        if (!inUse(number)) return number;
    }
    throw new Error("No free room number.");
}

/** Splits a TCP stream into its \0-terminated JSON frames; returns the frames and the unfinished rest. */
export function splitFrames(buffer: string): { frames: unknown[]; rest: string; invalid: number } {
    const parts = buffer.split("\0");
    const rest = parts.pop() ?? "";
    const frames: unknown[] = [];
    let invalid = 0;
    for (const part of parts) {
        if (part.trim() === "") continue;
        try {
            frames.push(JSON.parse(part));
        } catch {
            invalid++;
        }
    }
    return { frames, rest, invalid };
}
