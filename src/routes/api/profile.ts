import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import charactersAsset from "../../../assets/character.json";
import { PartyCategory, Player, PlayerCharacter } from "../../data/types";
import {
    PlayerProfileSettings,
    getAccountPlayers,
    getPlayerCharactersSync,
    getPlayerPartyGroupListSync,
    getPlayerProfileSettingsSync,
    getPlayerSync,
    getSession,
    updatePlayerProfileSettingsSync,
    updatePlayerSync,
} from "../../data/wdfpData";
import { getRankByPt } from "../../lib/coopRoom";
import { generateDataHeaders } from "../../utils";

const MAX_OWNED_CHARACTER_COUNT = Object.keys(charactersAsset as Record<string, unknown>).length;
const MAX_OWNED_DEGREE_COUNT = 1;

async function resolvePlayerByViewerId(viewerId: number): Promise<
    | { ok: true; playerId: number; player: Player }
    | { ok: false; status: 400 | 500; message: string }
> {
    if (!viewerId || isNaN(viewerId)) {
        return { ok: false, status: 400, message: "Invalid request body." };
    }
    const session = await getSession(viewerId.toString());
    if (!session) {
        return { ok: false, status: 400, message: "Invalid viewer id." };
    }
    const playerIds = await getAccountPlayers(session.accountId);
    const playerId = playerIds[0];
    const player = !isNaN(playerId) ? getPlayerSync(playerId) : null;
    if (player === null) {
        return { ok: false, status: 500, message: "No players bound to account." };
    }
    return { ok: true, playerId, player };
}

function sendError(reply: FastifyReply, resolved: { status: 400 | 500; message: string }) {
    return reply.status(resolved.status).send({
        error: resolved.status === 400 ? "Bad Request" : "Internal Server Error",
        message: resolved.message,
    });
}

function buildProfileCounts(playerId: number, characters: Record<string, PlayerCharacter>) {
    const ownedCharacterList = Object.values(characters);
    const ownedCharacterCount = ownedCharacterList.length;
    const openedManaBoardSecondCount = ownedCharacterList.filter(
        (c) => (c.manaBoardIndex ?? 0) >= 2
    ).length;
    const player = getPlayerSync(playerId);
    const ownedDegreeCount = player?.degreeId && player.degreeId !== 1 ? 2 : 1;

    return {
        owned_character_count: ownedCharacterCount,
        max_owned_character_count: Math.max(MAX_OWNED_CHARACTER_COUNT, ownedCharacterCount),
        opened_mana_board_second_count: openedManaBoardSecondCount,
        max_opened_mana_board_second_count: Math.max(MAX_OWNED_CHARACTER_COUNT, openedManaBoardSecondCount),
        owned_degree_count: ownedDegreeCount,
        max_owned_degree_count: Math.max(MAX_OWNED_DEGREE_COUNT, ownedDegreeCount),
    };
}

function serializeProfileExBoost(c: PlayerCharacter | undefined) {
    if (!c?.exBoost || !Array.isArray(c.exBoost.abilityIdList) || c.exBoost.abilityIdList.length === 0) {
        return null;
    }
    return {
        status_id: c.exBoost.statusId,
        ability_id_list: c.exBoost.abilityIdList,
    };
}

function buildUserPartyGroupList(playerId: number) {
    const groups = getPlayerPartyGroupListSync(playerId, PartyCategory.NORMAL);
    return Object.entries(groups)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([groupId, group]) => ({
            party_group_id: Number(groupId),
            party_group_color_id: group.colorId,
            party_list: Object.entries(group.list)
                .sort(([a], [b]) => Number(a) - Number(b))
                .map(([slot, party]) => ({
                    party_id: Number(slot),
                    party_name: party.name,
                    party_edited: party.edited,
                    character_ids: [0, 1, 2].map((i) => party.characterIds[i] ?? null),
                    unison_character_ids: [0, 1, 2].map((i) => party.unisonCharacterIds[i] ?? null),
                    equipment_ids: [0, 1, 2].map((i) => party.equipmentIds[i] ?? null),
                    ability_soul_ids: [0, 1, 2].map((i) => party.abilitySoulIds[i] ?? null),
                    options: {
                        allow_other_players_to_heal_me: party.options.allowOtherPlayersToHealMe,
                    },
                })),
        }));
}

function buildFavoriteCharacter(
    player: Player,
    characters: Record<string, PlayerCharacter>
) {
    const groups = getPlayerPartyGroupListSync(player.id, PartyCategory.NORMAL);
    const firstGroup = Object.entries(groups).sort(([a], [b]) => Number(a) - Number(b))[0]?.[1];
    const firstParty = firstGroup
        ? Object.entries(firstGroup.list).sort(([a], [b]) => Number(a) - Number(b))[0]?.[1]
        : undefined;

    const characterIds = [0, 1, 2].map((i) => {
        if (firstParty) return firstParty.characterIds[i] ?? null;
        return i === 0 ? (player.leaderCharacterId || null) : null;
    });
    const unisonCharacterIds = [0, 1, 2].map((i) =>
        firstParty ? (firstParty.unisonCharacterIds[i] ?? null) : null
    );

    return {
        character_ids: characterIds,
        unison_character_ids: unisonCharacterIds,
        character_ex_boost: characterIds.map((id) =>
            id !== null ? serializeProfileExBoost(characters[String(id)]) : null
        ),
        unison_character_ex_boost: unisonCharacterIds.map((id) =>
            id !== null ? serializeProfileExBoost(characters[String(id)]) : null
        ),
    };
}

const routes = async (fastify: FastifyInstance) => {
    fastify.post("/get_my_profile", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayerByViewerId(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        const characters = getPlayerCharactersSync(resolved.playerId);
        const profileInfo = buildProfileCounts(resolved.playerId, characters);
        const profileSettings = getPlayerProfileSettingsSync(resolved.playerId);
        const userPartyGroupList = buildUserPartyGroupList(resolved.playerId);

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                profile_info: profileInfo,
                profile_settings: profileSettings,
                user_party_group_list: userPartyGroupList,
            },
        });
    });

    fastify.post("/get_profile", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number; target_viewer_id?: number };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayerByViewerId(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        const targetViewerId = Number(body?.target_viewer_id ?? viewerId);
        const targetResolved = targetViewerId === viewerId
            ? resolved
            : await resolvePlayerByViewerId(targetViewerId);
        if (!targetResolved.ok) return sendError(reply, targetResolved);

        const target = targetResolved.player;
        const characters = getPlayerCharactersSync(target.id);
        const counts = buildProfileCounts(target.id, characters);
        const favoriteCharacter = buildFavoriteCharacter(target, characters);
        const leaderCharId = favoriteCharacter.character_ids[0] ?? target.leaderCharacterId;
        const leaderChar = leaderCharId ? characters[String(leaderCharId)] : undefined;

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                favorite_character: favoriteCharacter,
                target_user_info: {
                    viewer_id: targetViewerId,
                    name: target.name,
                    comment: target.comment,
                    degree_id: target.degreeId || 1,
                    follow_state: 0,
                    kakao_pid: "",
                    leader_character_full_shot_evolution_level: leaderChar?.evolutionLevel ?? 0,
                    rank: getRankByPt(target.rankPoint)?.rank ?? 1,
                    role: target.role,
                    ...counts,
                },
            },
        });
    });

    fastify.post("/get_degree_list", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayerByViewerId(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        const degreeIds = Array.from(new Set([1, resolved.player.degreeId || 1]));

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                degree_ids: degreeIds,
            },
        });
    });

    fastify.post("/rename", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number; name?: string };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayerByViewerId(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        const name = String(body?.name ?? "").trim();
        if (!name) {
            return reply.status(400).send({
                error: "Bad Request",
                message: "Invalid name.",
            });
        }

        updatePlayerSync({
            id: resolved.playerId,
            name,
        });

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {},
        });
    });

    fastify.post("/update_comment", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number; comment?: string };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayerByViewerId(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        const comment = typeof body?.comment === "string" ? body.comment : "";
        updatePlayerSync({
            id: resolved.playerId,
            comment,
        });

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {},
        });
    });

    fastify.post("/update_degree", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number; degree_id?: number };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayerByViewerId(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        const degreeId = Number(body?.degree_id);
        if (!degreeId || isNaN(degreeId)) {
            return reply.status(400).send({
                error: "Bad Request",
                message: "Invalid degree_id.",
            });
        }

        updatePlayerSync({
            id: resolved.playerId,
            degreeId,
        });

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {},
        });
    });

    fastify.post("/update_profile_settings", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as {
            viewer_id: number;
            profile_settings?: Partial<PlayerProfileSettings>;
        };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayerByViewerId(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        const nextSettings = updatePlayerProfileSettingsSync(
            resolved.playerId,
            body?.profile_settings ?? {}
        );

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                profile_settings: nextSettings,
            },
        });
    });
};

export default routes;
