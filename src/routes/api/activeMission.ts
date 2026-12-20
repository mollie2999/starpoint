// Handles claiming Active Mission / Step-Up Mission rewards.

import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getAccountPlayers, getSession } from "../../data/wdfpData";
import { ActiveMissionReceiveRequest, claimActiveMissionsSync } from "../../lib/activeMission";
import { generateDataHeaders } from "../../utils";

interface ReceiveBody {
    viewer_id: number
    api_count: number
    active_mission_list: ActiveMissionReceiveRequest[]
}

const routes = async (fastify: FastifyInstance) => {
    fastify.post("/receive", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as ReceiveBody

        const viewerId = body?.viewer_id
        if (!viewerId || isNaN(viewerId) || !Array.isArray(body?.active_mission_list)) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Invalid request body."
        })

        const viewerIdSession = await getSession(viewerId.toString())
        if (!viewerIdSession) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Invalid viewer id."
        })

        const playerIds = await getAccountPlayers(viewerIdSession.accountId)
        const playerId = playerIds[0]
        if (isNaN(playerId)) return reply.status(500).send({
            "error": "Internal Server Error",
            "message": "No players bound to account."
        })

        const responseData = claimActiveMissionsSync(playerId, body.active_mission_list)

        reply.header("content-type", "application/x-msgpack")
        return reply.status(200).send({
            "data_headers": generateDataHeaders({
                viewer_id: viewerId
            }),
            "data": responseData
        })
    })
}

export default routes;
