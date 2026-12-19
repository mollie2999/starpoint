import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getAccountPlayers, getPlayerSync, getSession } from "../../data/wdfpData";
import { generateDataHeaders } from "../../utils";

const routes = async (fastify: FastifyInstance) => {
    fastify.post("/lists", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { viewer_id: number };
        const viewerId = Number(body?.viewer_id);
        if (!viewerId || isNaN(viewerId)) {
            return reply.status(400).send({
                error: "Bad Request",
                message: "Invalid request body.",
            });
        }

        const session = await getSession(viewerId.toString());
        if (!session) {
            return reply.status(400).send({
                error: "Bad Request",
                message: "Invalid viewer id.",
            });
        }

        const playerIds = await getAccountPlayers(session.accountId);
        const playerId = playerIds[0];
        const player = !isNaN(playerId) ? getPlayerSync(playerId) : null;
        if (player === null) {
            return reply.status(500).send({
                error: "Internal Server Error",
                message: "No players bound to account.",
            });
        }

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                follow_info: [],
                followed_count: 0,
            },
        });
    });
};

export default routes;
