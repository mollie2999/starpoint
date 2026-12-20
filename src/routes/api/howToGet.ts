// Handles item/equipment acquisition source lookups ("Where to Find").

import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { deserializeClientDate } from "../../data/utils";
import { getSession } from "../../data/wdfpData";
import { findHowToGetSync } from "../../lib/assets";
import { ShopType } from "../../lib/types";
import { generateDataHeaders, getServerDate } from "../../utils";

interface GetListBody {
    viewer_id: number
    item_id?: number
    equipment_id?: number
}

const routes = async (fastify: FastifyInstance) => {
    fastify.post("/get_list", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as GetListBody

        const viewerId = body?.viewer_id
        if (!viewerId || isNaN(viewerId)) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Invalid request body."
        })

        const viewerIdSession = await getSession(viewerId.toString())
        if (!viewerIdSession) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Invalid viewer id."
        })

        const hasItemId = body.item_id !== undefined && !isNaN(Number(body.item_id))
        const hasEquipmentId = body.equipment_id !== undefined && !isNaN(Number(body.equipment_id))

        if (!hasItemId && !hasEquipmentId) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Missing item_id or equipment_id."
        })

        const targetType = hasItemId ? "item" : "equipment"
        const targetId = Number(hasItemId ? body.item_id : body.equipment_id)

        const { shops, boxGachaIds } = findHowToGetSync(targetType, targetId)
        const nowMs = getServerDate().getTime()

        const shopSalesList: Object[] = []
        for (const match of shops) {
            const from = deserializeClientDate(match.item.availableFrom)
            const until = match.item.availableUntil === null ? null : deserializeClientDate(match.item.availableUntil)
            if (nowMs < from.getTime() || (until !== null && until.getTime() <= nowMs)) {
                continue
            }

            const stockQuantity = typeof match.item.stock === "number" ? match.item.stock : -1
            const entry: Record<string, unknown> = {
                "shop_item_id": match.shopItemId,
                "stock_quantity": stockQuantity,
                "today_purchase_num": 0,
                "this_month_purchase_num": 0,
                "total_purchase_num": 0,
                "group_info": {
                    "group_total_stock_quantity": stockQuantity,
                    "group_total_purchase_num": 0,
                    "multi_stage": false
                },
                "shop_type": match.shopType
            }

            shopSalesList.push(entry)
        }

        reply.header("content-type", "application/x-msgpack")
        return reply.status(200).send({
            "data_headers": generateDataHeaders({
                viewer_id: viewerId
            }),
            "data": {
                "box_gacha_id_list": boxGachaIds,
                "unselected_lineup_shop_sales_list": [],
                "shop_sales_list": shopSalesList
            }
        })
    })
}

export default routes;
