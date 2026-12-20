import stepUpMissionsData from "../../assets/step_up_missions.json";
import mainQuestsData from "../../assets/main_quest.json";
import exQuestsData from "../../assets/ex_quest.json";
import {
    getPlayerActiveMissionFactsSync,
    getPlayerActiveMissionsSync,
    getPlayerSync,
    runWdfpDataTransaction,
    upsertPlayerActiveMissionStageSync,
    upsertPlayerActiveMissionSync
} from "../data/wdfpData";
import { givePlayerRewardsSync } from "./quest";
import { QuestCategory, Reward, RewardType } from "./types";
import { getServerTime } from "../utils";

interface StepUpMissionReward {
    type: RewardType
    count: number
    id?: number
}

interface StepUpMissionDef {
    id: number
    phase: number
    key: string
    target: number
    rewards: StepUpMissionReward[]
}

export interface ClientActiveMissionUpdate {
    mission_id: number
    progress_value: number
    stages: {
        stage: number
        received: boolean
    }[]
}

const STEP_UP_MISSIONS: Record<string, StepUpMissionDef> = stepUpMissionsData as Record<string, StepUpMissionDef>

const PHASE_MEMBERS: Record<number, number[]> = {
    1: [11010, 11020, 11030, 11040, 11050, 11060, 11070, 11080, 11090, 11100],
    2: [12010, 12020, 12030, 12040, 12050, 12060, 12070, 12080, 12090, 12100],
    3: [13010, 13020, 13030, 13040, 13050, 13060, 13070, 13080, 13090, 13100],
    4: [14010, 14020, 14030, 14040, 14050, 14060, 14070, 14080, 14090, 14100]
}

const LEVEL_40_EXP = 11416
const KATANA_GHOST_ID = 141003 // Murakumo

// Precompute battle quest IDs for chapters 1..6 (for SS-rank completion checks)
const MAIN_CH1_6_BATTLE_IDS = Object.entries(mainQuestsData as Record<string, Record<string, unknown>>)
    .filter(([id, q]) => {
        const n = Number(id)
        return n >= 1000000 && n < 7000000 && "sPlusRewardId" in q
    })
    .map(([id]) => Number(id))

const EX_CH1_6_BATTLE_IDS = Object.entries(exQuestsData as Record<string, Record<string, unknown>>)
    .filter(([id, q]) => {
        const n = Number(id)
        return n >= 1000000 && n < 7000000 && "sPlusRewardId" in q
    })
    .map(([id]) => Number(id))

// Necropolis / Collapse (category 6, prefix 19)
const NECROPOLIS_LV50_IDS = new Set([19001, 19004, 19007, 19010, 19013, 19016])
const NECROPOLIS_LV60_IDS = new Set([19002, 19005, 19008, 19011, 19014, 19017])
const NECROPOLIS_LV70_IDS = new Set([19003, 19006, 19009, 19012, 19015, 19018])

function getStageReceived(stages: Record<string, boolean> | never[], stageId: number): boolean | undefined {
    if (Array.isArray(stages)) return undefined
    const val = stages[String(stageId)]
    return typeof val === "boolean" ? val : undefined
}

function serializeUpdate(missionId: number, progress: number, stage1Received: boolean | undefined): ClientActiveMissionUpdate {
    return {
        mission_id: missionId,
        progress_value: progress,
        stages: stage1Received === undefined ? [] : [
            {
                stage: 1,
                received: stage1Received
            }
        ]
    }
}

export function reconcileActiveMissionsSync(playerId: number): ClientActiveMissionUpdate[] {
    const facts = getPlayerActiveMissionFactsSync(playerId)
    const current = getPlayerActiveMissionsSync(playerId)

    const clearedBySection = new Map<number, Map<number, number | null>>()
    for (const row of facts.questRows) {
        let bucket = clearedBySection.get(row.section)
        if (!bucket) {
            bucket = new Map()
            clearedBySection.set(row.section, bucket)
        }
        bucket.set(row.quest_id, row.clear_rank)
    }

    const mainCleared = clearedBySection.get(QuestCategory.MAIN) ?? new Map<number, number | null>()
    const bossCleared = clearedBySection.get(QuestCategory.BOSS_BATTLE) ?? new Map<number, number | null>()
    const charCleared = clearedBySection.get(QuestCategory.CHARACTER) ?? new Map<number, number | null>()
    const exCleared = clearedBySection.get(QuestCategory.EX) ?? new Map<number, number | null>()
    const dailyWeekCleared = clearedBySection.get(QuestCategory.DAILY_WEEK_EVENT) ?? new Map<number, number | null>()
    const challengeCleared = clearedBySection.get(QuestCategory.CHALLENGE_DUNGEON_EVENT) ?? new Map<number, number | null>()
    const dailyExpManaCleared = clearedBySection.get(QuestCategory.DAILY_EXP_MANA_EVENT) ?? new Map<number, number | null>()
    const practiceCleared = clearedBySection.get(QuestCategory.PRACTICE) ?? new Map<number, number | null>()

    const hasPartyEquip = facts.partyRows.some(p => p.equipment_1 !== null || p.equipment_2 !== null || p.equipment_3 !== null)
    const hasPartyUnison = facts.partyRows.some(p => p.unison_character_1 !== null || p.unison_character_2 !== null || p.unison_character_3 !== null)
    const hasPartySoul = facts.partyRows.some(p => p.ability_soul_1 !== null || p.ability_soul_2 !== null || p.ability_soul_3 !== null)

    const equipAwakenSum = facts.equipmentRows.reduce((sum, eq) => sum + Math.max(0, eq.level - 1), 0)
    const hasEquipLevel5 = facts.equipmentRows.some(eq => eq.level >= 5)
    const hasCharLevel40 = facts.characterRows.some(ch => ch.exp >= LEVEL_40_EXP)
    const hasCharExp = facts.characterRows.some(ch => ch.exp > 0)
    const evolvedCount = facts.characterRows.filter(ch => ch.evolution_level >= 1).length
    const overLimitSum = facts.characterRows.reduce((sum, ch) => sum + Math.max(0, ch.over_limit_step), 0)
    const ownsMurakumo = facts.characterRows.some(ch => ch.id === KATANA_GHOST_ID)

    const hasBossMinDiff = (minDiff: number) => {
        for (const qid of bossCleared.keys()) {
            const diff = qid % 1000
            if (diff >= minDiff) return true
        }
        return false
    }

    const dailyElementCount = Array.from(dailyWeekCleared.keys()).filter(qid => qid < 19000).length
    const necropolisCount = Array.from(dailyWeekCleared.keys()).filter(qid => qid >= 19000).length + Array.from(challengeCleared.keys()).filter(qid => qid >= 1001 && qid < 2000).length
    const necropolisLv50 = Array.from(dailyWeekCleared.keys()).some(qid => NECROPOLIS_LV50_IDS.has(qid))
    const necropolisLv60 = Array.from(dailyWeekCleared.keys()).some(qid => NECROPOLIS_LV60_IDS.has(qid))
    const necropolisLv70 = Array.from(dailyWeekCleared.keys()).some(qid => NECROPOLIS_LV70_IDS.has(qid))
    const yugenCleared = Array.from(challengeCleared.keys()).some(qid => qid >= 2001)

    const mainCh1_6AllSS = MAIN_CH1_6_BATTLE_IDS.length > 0 && MAIN_CH1_6_BATTLE_IDS.every(qid => mainCleared.get(qid) === 5)
    const exCh1_6AllSS = EX_CH1_6_BATTLE_IDS.length > 0 && EX_CH1_6_BATTLE_IDS.every(qid => exCleared.get(qid) === 5)

    const c = facts.counters

    const evaluated: Record<number, number> = {
        // Phase 1: Rookie
        11010: charCleared.size,
        11020: Math.max(c["party_equip"] ?? 0, hasPartyEquip ? 1 : 0),
        11030: Math.max(c["equip_upgrade"] ?? 0, equipAwakenSum),
        11040: Math.max(c["party_unison"] ?? 0, hasPartyUnison ? 1 : 0),
        11050: mainCleared.has(1008004) ? 1 : 0,
        11060: dailyElementCount,
        11070: facts.manaNodeCount,
        11080: dailyExpManaCleared.size,
        11090: Math.max(c["inject_exp"] ?? 0, hasCharExp ? 1 : 0),
        11100: mainCleared.has(2009007) ? 1 : 0,

        // Phase 2: Beginner
        12010: c["treasure_shop_buy"] ?? 0,
        12020: mainCleared.has(3013003) ? 1 : 0,
        12030: hasCharLevel40 ? 40 : 0,
        12040: evolvedCount,
        12050: mainCleared.has(4011005) ? 1 : 0,
        12060: dailyExpManaCleared.has(1005) ? 1 : 0,
        12070: exCleared.has(1008001) ? 1 : 0,
        12080: Math.max(c["boss_battle_clear"] ?? 0, bossCleared.size),
        12090: hasBossMinDiff(2) ? 1 : 0,
        12100: necropolisCount > 0 ? 1 : 0,

        // Phase 3: Intermediate
        13010: mainCleared.has(5013004) ? 1 : 0,
        13020: evolvedCount,
        13030: mainCleared.has(6010006) ? 1 : 0,
        13040: overLimitSum,
        13050: dailyExpManaCleared.has(1006) ? 1 : 0,
        13060: necropolisLv50 ? 1 : 0,
        13070: yugenCleared ? 1 : 0,
        13080: hasBossMinDiff(3) ? 1 : 0,
        13090: mainCh1_6AllSS ? 1 : 0,
        13100: c["boss_coin_equip_buy"] ?? 0,

        // Phase 4: Advanced
        14010: practiceCleared.size,
        14020: mainCleared.has(7014004) ? 1 : 0,
        14030: exCh1_6AllSS ? 1 : 0,
        14040: hasBossMinDiff(4) ? 1 : 0,
        14050: hasEquipLevel5 ? 1 : 0,
        14060: Math.max(c["party_soul"] ?? 0, hasPartySoul ? 1 : 0),
        14070: facts.bondTokenCount,
        14080: ownsMurakumo ? 1 : 0,
        14090: necropolisLv60 ? 1 : 0,
        14100: necropolisLv70 ? 1 : 0
    }

    const updatedProgress = new Map<number, number>()
    const updatedStage = new Map<number, boolean | undefined>()
    const changed: ClientActiveMissionUpdate[] = []

    const applyMission = (missionId: number, candidateProgress: number) => {
        const def = STEP_UP_MISSIONS[String(missionId)]
        if (!def) return

        const existing = current[String(missionId)]
        const prevProgress = existing?.progress ?? 0
        const nextProgress = Math.max(prevProgress, candidateProgress)
        const prevStage = existing ? getStageReceived(existing.stages, 1) : undefined
        const nextStage: boolean | undefined =
            prevStage !== undefined
                ? prevStage
                : nextProgress >= def.target
                    ? false
                    : undefined

        updatedProgress.set(missionId, nextProgress)
        updatedStage.set(missionId, nextStage)

        const progressChanged = nextProgress > prevProgress
        const stageChanged = nextStage !== prevStage

        if (progressChanged || stageChanged) {
            upsertPlayerActiveMissionSync(playerId, missionId, nextProgress)
            if (nextStage !== undefined && stageChanged) {
                upsertPlayerActiveMissionStageSync(playerId, missionId, 1, nextStage)
            }
            changed.push(serializeUpdate(missionId, nextProgress, nextStage))
        }
    }

    runWdfpDataTransaction(() => {
        for (const [idStr, prog] of Object.entries(evaluated)) {
            const id = Number(idStr)
            if (prog > 0 || current[idStr] !== undefined) {
                applyMission(id, prog)
            }
        }

        // Fixed-point pass for phase completion missions (11110, 12110, 13110, 14110)
        for (const phase of [1, 2, 3, 4]) {
            const allClearId = 10000 + phase * 1000 + 110
            const members = PHASE_MEMBERS[phase]
            const completedCount = members.filter(mid => {
                const def = STEP_UP_MISSIONS[String(mid)]
                const prog = updatedProgress.get(mid) ?? current[String(mid)]?.progress ?? 0
                return def !== undefined && prog >= def.target
            }).length

            if (completedCount > 0 || current[String(allClearId)] !== undefined) {
                applyMission(allClearId, completedCount)
            }
        }
    })

    return changed
}

export interface ActiveMissionReceiveRequest {
    mission_id: number
    stages: number[]
}

export function claimActiveMissionsSync(
    playerId: number,
    requests: ActiveMissionReceiveRequest[]
) {
    // Reconcile first so newly-met thresholds have stage 1 ready
    reconcileActiveMissionsSync(playerId)

    const current = getPlayerActiveMissionsSync(playerId)
    const rewardsToGive: Reward[] = []
    const claimedUpdates: ClientActiveMissionUpdate[] = []

    const rewardResult = runWdfpDataTransaction(() => {
        for (const req of requests) {
            const missionId = Number(req.mission_id)
            const def = STEP_UP_MISSIONS[String(missionId)]
            if (!def) continue

            const existing = current[String(missionId)]
            if (!existing) continue

            const stageIds = Array.isArray(req.stages) ? req.stages.map(Number) : []
            if (!stageIds.includes(1)) continue

            if (existing.progress < def.target) continue
            const stageReceived = getStageReceived(existing.stages, 1)
            if (stageReceived === true) continue

            upsertPlayerActiveMissionStageSync(playerId, missionId, 1, true)

            for (const rw of def.rewards) {
                rewardsToGive.push({
                    name: "",
                    type: rw.type,
                    id: rw.id,
                    count: rw.count
                } as Reward)
            }

            claimedUpdates.push(serializeUpdate(missionId, existing.progress, true))
        }

        return rewardsToGive.length > 0 ? givePlayerRewardsSync(playerId, rewardsToGive) : null
    })

    const player = getPlayerSync(playerId)

    // Reconcile again in case claiming unlocked anything (defensive)
    const postUpdates = reconcileActiveMissionsSync(playerId)
    const mergedMap = new Map<number, ClientActiveMissionUpdate>()
    for (const u of [...claimedUpdates, ...postUpdates]) {
        mergedMap.set(u.mission_id, u)
    }

    const data: Record<string, unknown> = {
        "active_mission_list": Array.from(mergedMap.values()),
        "user_info": {
            "free_vmoney": player?.freeVmoney ?? 0,
            "free_mana": player?.freeMana ?? 0,
            "exp_pool": player?.expPool ?? 0,
            "exp_pooled_time": getServerTime(player?.expPooledTime ?? new Date())
        },
        "item_list": rewardResult?.items ?? {},
        "mail_arrived": false
    }

    if (rewardResult && rewardResult.character_list.length > 0) {
        data["character_list"] = rewardResult.character_list
        data["joined_character_id_list"] = rewardResult.joined_character_id_list
    }
    if (rewardResult && rewardResult.equipment_list.length > 0) {
        data["equipment_list"] = rewardResult.equipment_list
    }

    return data
}
