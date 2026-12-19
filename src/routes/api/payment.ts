// Mock free store for Starpoint (private server — no real money charges).
// Uses official store product IDs from master/payment/android_payment.orderedmap.

import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getAccountPlayers, getPlayerSync, getSession, updatePlayerSync } from "../../data/wdfpData";
import { generateDataHeaders } from "../../utils";

interface MockProduct {
    id: string;
    name: string;
    paidVmoney: number;
    freeVmoney: number;
    mana: number;
}

const PAYMENT_CATALOG: MockProduct[] = [
    { id: "gs.kg.worldflipper.pakage_monthly", name: "Monthly Pack", paidVmoney: 500, freeVmoney: 1500, mana: 30000 },
    { id: "gs.kg.worldflipper.pakage_rank", name: "Rank Achievement Pack", paidVmoney: 3000, freeVmoney: 500, mana: 0 },
    { id: "gs.kg.worldflipper.pakage_monthly_90", name: "90-Day Monthly Pack", paidVmoney: 1000, freeVmoney: 100, mana: 0 },
    { id: "gs.kg.worldflipper.pakage_monthly_stamina", name: "Staminade Monthly Pack", paidVmoney: 110, freeVmoney: 0, mana: 0 },
    { id: "gs.kg.worldflipper.pakage_monthly_kareido", name: "Kaleido Boost Monthly Pack", paidVmoney: 110, freeVmoney: 0, mana: 0 },
    { id: "gs.kg.worldflipper.pakage_monthly_boss", name: "Boss Boost Monthly Pack", paidVmoney: 110, freeVmoney: 0, mana: 0 },
    { id: "gs.kg.worldflipper.pakage_rank_2", name: "Rank Achievement Pack II", paidVmoney: 3000, freeVmoney: 1000, mana: 0 },
    { id: "gs.kg.worldflipper.pakage_rank_3_1", name: "Rank Achievement Pack III", paidVmoney: 3000, freeVmoney: 1000, mana: 0 },
    { id: "gs.kg.worldflipper.pakage_rank_4", name: "Rank Achievement Pack IV", paidVmoney: 3000, freeVmoney: 1000, mana: 0 },
    { id: "gs.kg.worldflipper.pakage_challenge_boost", name: "Challenge Single Battles Boost Pack", paidVmoney: 110, freeVmoney: 0, mana: 0 },
];

const catalogById = new Map<string, MockProduct>(PAYMENT_CATALOG.map((p) => [p.id, p]));
const pendingProductByPlayer = new Map<number, string>();
let mockTxSeq = 1;

function buildPaymentItemList() {
    return PAYMENT_CATALOG.map((p) => ({
        store_product_id: p.id,
        age_limit: false,
        available_after_minutes: null,
        can_be_bought: "Possible",
        ended_after_minutes: null,
        is_displayable: true,
        monthly_alert: false,
        purchased_times: 0,
        remain_receive_minutes: null,
    }));
}

async function resolvePlayer(viewerId: number) {
    if (!viewerId || isNaN(viewerId)) return { ok: false as const, status: 400 as const, message: "Invalid request body." };
    const session = await getSession(viewerId.toString());
    if (!session) return { ok: false as const, status: 400 as const, message: "Invalid viewer id." };
    const playerIds = await getAccountPlayers(session.accountId);
    const playerId = playerIds[0];
    const player = !isNaN(playerId) ? getPlayerSync(playerId) : null;
    if (player === null) return { ok: false as const, status: 500 as const, message: "No players bound to account." };
    return { ok: true as const, playerId, player };
}

function sendError(reply: FastifyReply, resolved: { status: 400 | 500; message: string }) {
    return reply.status(resolved.status).send({
        error: resolved.status === 400 ? "Bad Request" : "Internal Server Error",
        message: resolved.message,
    });
}

const routes = async (fastify: FastifyInstance) => {
    fastify.post("/item_list", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { api_count?: number; viewer_id: number };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayer(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                payment_item_list: buildPaymentItemList(),
            },
        });
    });

    fastify.post("/start", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number; product_id?: string };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayer(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        const productId = String(body?.product_id ?? "").trim();
        if (productId) {
            pendingProductByPlayer.set(resolved.playerId, productId);
        }
        console.log(`[payment] start player=${resolved.playerId} product_id=${productId || "(empty)"}`);

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                transaction_id: `starpoint-mock-${Date.now()}-${mockTxSeq++}`,
            },
        });
    });

    fastify.post("/finish", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as {
            viewer_id: number;
            product_id?: string;
            original_receipt?: string;
            currency_code?: string;
            price_number?: number;
            transaction_id?: string;
        };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayer(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        const txId = String(body?.transaction_id ?? "");
        const txParts = txId.split(":");
        const productId =
            String(body?.product_id ?? "").trim() ||
            pendingProductByPlayer.get(resolved.playerId) ||
            (txParts.length >= 3 ? txParts.slice(2).join(":") : "");
        pendingProductByPlayer.delete(resolved.playerId);

        const product = catalogById.get(productId) ?? {
            id: productId || "unknown",
            name: productId || "Mock Lodestar Beads",
            paidVmoney: 500,
            freeVmoney: 0,
            mana: 0,
        };

        const afterVmoney = resolved.player.vmoney + product.paidVmoney;
        const afterFreeVmoney = resolved.player.freeVmoney + product.freeVmoney;
        const afterMana = resolved.player.freeMana + product.mana;

        updatePlayerSync({
            id: resolved.playerId,
            vmoney: afterVmoney,
            freeVmoney: afterFreeVmoney,
            freeMana: afterMana,
        });

        console.log(
            `[payment] finish player=${resolved.playerId} product=${product.id} +${product.paidVmoney} paid +${product.freeVmoney} free +${product.mana} mana (tx=${txId})`,
        );

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                after_free_vmoney: afterFreeVmoney,
                after_vmoney: afterVmoney,
                first_payment: false,
                first_time: false,
                premium_bonus_list: [],
                purchased_times_list: {},
            },
        });
    });

    fastify.post("/detail_items", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayer(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                mana_detail_items: {},
                vmoney_detail_items: {},
            },
        });
    });

    fastify.post("/update_birth", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number };
        const viewerId = Number(body?.viewer_id);
        const resolved = await resolvePlayer(viewerId);
        if (!resolved.ok) return sendError(reply, resolved);

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {},
        });
    });
};

export default routes;
