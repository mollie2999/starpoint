import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { setServerTime } from "../../utils";

interface TimeQuery {
    time: string | undefined
}

const routes = async (fastify: FastifyInstance) => {

    fastify.get("/resetTime", async (request: FastifyRequest, reply: FastifyReply) => {
        try {
            // convert string to date
            setServerTime(null)
        } catch (error) { }

        return reply.redirect(`/`);
    })

    fastify.get("/time", async (request: FastifyRequest, reply: FastifyReply) => {
        const newTime = (request.query as TimeQuery).time
        if (!newTime) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Invalid query parameters."
        })

        try {
            // Normalize datetime-local values with or without seconds ("YYYY-MM-DDTHH:mm" -> ":00.000Z")
            let normalized = newTime.trim()
            if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) {
                normalized += ":00.000Z"
            } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized)) {
                normalized += ".000Z"
            }
            const time = new Date(normalized)
            if (isNaN(time.getTime())) {
                return reply.status(400).send({
                    "error": "Bad Request",
                    "message": "Invalid time value."
                })
            }

            setServerTime(time)

        } catch (error) {
            return reply.status(400).send({
                "error": "Bad Request",
                "message": "Invalid time value."
            })
        }

        return reply.redirect(`/`);
    })
}

export default routes;