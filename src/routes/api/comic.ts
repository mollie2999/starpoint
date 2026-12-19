import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getSession } from "../../data/wdfpData";
import { generateDataHeaders } from "../../utils";
import comicsEnData from "../../../assets/comics.json";

interface ComicAssetEntry {
    episode: number;
    title: string;
    commenceTime: string;
}

interface GetListBody {
    api_count?: number;
    viewer_id: number;
    kind?: number;
    page_index?: number;
}

const CDN_BASE = "https://wfjukebox.b-cdn.net/comics";
const PAGE_SIZE = 9;
const STELLA_TITLES = [
    "Basic Guide to Dashing",
    "Intermediate Guide to Dashing",
    "Skill Gauges",
    "How to Build Skill Chains",
    "Guarding",
    "Aiming for Soft Spots",
    "The Mana Board",
    "Leveling Up",
    "Power Flips",
    "Elements",
    "Awakening Armaments",
    "Ability Cores",
    "Seconds",
];

const mainComics = (comicsEnData as ComicAssetEntry[])
    .slice()
    .sort((a, b) => b.episode - a.episode);

const stellaComics: ComicAssetEntry[] = STELLA_TITLES.map((title, i) => ({
    episode: i + 1,
    title,
    commenceTime: "",
})).sort((a, b) => b.episode - a.episode);

const routes = async (fastify: FastifyInstance) => {
    fastify.post("/get_list", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as GetListBody;

        const viewerId = body?.viewer_id;
        if (!viewerId || isNaN(viewerId)) {
            return reply.status(400).send({
                error: "Bad Request",
                message: "Invalid request body.",
            });
        }

        const viewerIdSession = await getSession(viewerId.toString());
        if (!viewerIdSession) {
            return reply.status(400).send({
                error: "Bad Request",
                message: "Invalid viewer id.",
            });
        }

        const isStella = Number(body.kind) === 1;
        const folder = isStella ? "stella-en" : "comics-en";
        const list = isStella ? stellaComics : mainComics;

        const rawPage = Number(body.page_index ?? 0);
        const pageIndex = Number.isFinite(rawPage) && rawPage >= 0 ? Math.floor(rawPage) : 0;
        const start = pageIndex * PAGE_SIZE;
        const slice = list.slice(start, start + PAGE_SIZE);

        const comicList = slice.map((c) => ({
            episode: c.episode,
            title: c.title,
            media_image: {
                thumbnail_s: `${CDN_BASE}/${folder}/${c.episode}/small.png`,
                thumbnail_l: `${CDN_BASE}/${folder}/${c.episode}/large.png`,
                main: `${CDN_BASE}/${folder}/${c.episode}/base.png`,
            },
        }));

        reply.header("content-type", "application/x-msgpack");
        return reply.status(200).send({
            data_headers: generateDataHeaders({ viewer_id: viewerId }),
            data: {
                total_count: list.length,
                current_page_index: pageIndex,
                comic_list: comicList,
            },
        });
    });
};

export default routes;
