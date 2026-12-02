import { assertBranchAccess } from "../auth/branch-access.js";
import { requireProfessionalBranch } from "../auth/clinical-branch.js";
import { assertOperationSession } from "../auth/operation-session.js";
import { prisma } from "../db/prisma.js";
import { retryTransaction } from "../db/retry-transaction.js";

function formatTime(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(11, 16);
  return value.slice(0, 5);
}

function time(value) {
  return value ? new Date(`1970-01-01T${value}:00.000Z`) : null;
}

function dateOnly(value) {
  return value instanceof Date ? value : new Date(`${value}T00:00:00.000Z`);
}

function formatDate(value) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

function mapSchedule(row) {
  return {
    breakEnd: formatTime(row.break_end), breakStart: formatTime(row.break_start),
    dayOfWeek: row.day_of_week, endTime: formatTime(row.end_time),
    isWorking: row.is_working, startTime: formatTime(row.start_time),
  };
}

function mapOverride(row) {
  if (!row) return null;
  return {
    breakEnd: formatTime(row.break_end), breakStart: formatTime(row.break_start),
    date: formatDate(row.date), endTime: formatTime(row.end_time),
    isWorking: row.is_working, startTime: formatTime(row.start_time),
  };
}

function mapBlock(row) {
  return row ? { createdAt: row.created_at, endAt: row.end_at, id: row.id, reason: row.reason, startAt: row.start_at } : null;
}

export async function getWeeklySchedule(professionalId, branchId = null) {
  return (await prisma.professional_weekly_schedules.findMany({
    orderBy: { day_of_week: "asc" }, where: { professional_id: professionalId, branch_id: branchId },
  })).map(mapSchedule);
}

function writeSchedule(professionalId, branchId, actor, write) {
  return retryTransaction(prisma, async (client) => {
    await assertOperationSession(actor, client);
    await assertBranchAccess(actor, branchId, client);
    await requireProfessionalBranch(professionalId, branchId, client, { lock: true });
    return write(client);
  }, { isolationLevel: "Serializable" });
}

export async function saveWeeklySchedule(professionalId, days, branchId, actor) {
  return writeSchedule(professionalId, branchId, actor, async (client) => {
    for (const day of days) {
      const data = {
        break_end: time(day.breakEnd), break_start: time(day.breakStart),
        end_time: time(day.endTime), is_working: day.isWorking, start_time: time(day.startTime),
      };
      await client.professional_weekly_schedules.upsert({
        create: { ...data, day_of_week: day.dayOfWeek, professional_id: professionalId, branch_id: branchId },
        update: data,
        where: { professional_id_branch_id_day_of_week: { day_of_week: day.dayOfWeek, professional_id: professionalId, branch_id: branchId } },
      });
    }
    return (await client.professional_weekly_schedules.findMany({
      orderBy: { day_of_week: "asc" }, where: { professional_id: professionalId, branch_id: branchId },
    })).map(mapSchedule);
  });
}

export async function getScheduleOverrides(professionalId, from, to, branchId) {
  return (await prisma.professional_schedule_overrides.findMany({
    orderBy: { date: "asc" },
    where: { date: { gte: dateOnly(from), lte: dateOnly(to) }, professional_id: professionalId, branch_id: branchId },
  })).map(mapOverride);
}

export async function findScheduleOverride(professionalId, date, branchId = null) {
  return mapOverride(await prisma.professional_schedule_overrides.findFirst({
    where: { date: dateOnly(date), professional_id: professionalId, branch_id: branchId },
  }));
}

export async function upsertScheduleOverride(professionalId, date, override, actorUserId, branchId, actor) {
  const data = {
    break_end: time(override.breakEnd), break_start: time(override.breakStart),
    end_time: time(override.endTime), is_working: override.isWorking, start_time: time(override.startTime),
  };
  const result = await writeSchedule(professionalId, branchId, actor, (client) => client.professional_schedule_overrides.upsert({
    create: { ...data, created_by: actorUserId, date: dateOnly(date), professional_id: professionalId, branch_id: branchId },
    update: data,
    where: { professional_id_branch_id_date: { date: dateOnly(date), professional_id: professionalId, branch_id: branchId } },
  }));
  return mapOverride(result);
}

// Eliminar o cancelar remove agenda override de forma controlada y consistente
export async function removeScheduleOverride(professionalId, date, branchId, actor) {
  const result = await writeSchedule(professionalId, branchId, actor, (client) => client.professional_schedule_overrides.deleteMany({
    where: { date: dateOnly(date), professional_id: professionalId, branch_id: branchId },
  }));
  return result.count > 0;
}

export async function createScheduleBlock(professionalId, block, actorUserId, branchId, actor) {
  return writeSchedule(professionalId, branchId, actor, async (client) => {
    const conflict = await client.appointments.findFirst({
      select: { id: true },
      where: {
        end_at: { gt: block.startAt }, professional_id: professionalId,
        start_at: { lt: block.endAt }, status: { not: "CANCELLED" },
        // Una cita histórica puede corresponder a cualquier sede.
        OR: [{ branch_id: branchId ?? null }, { branch_id: null }],
      },
    });
    if (conflict) return { block: null, conflict: "APPOINTMENT" };
    const created = await client.professional_schedule_blocks.create({ data: {
      branch_id: branchId, created_by: actorUserId, end_at: block.endAt, professional_id: professionalId,
      reason: block.reason, start_at: block.startAt,
    } });
    return { block: mapBlock(created), conflict: null };
  });
}

export async function getScheduleBlocks(professionalId, from, to, branchId = null) {
  return (await prisma.professional_schedule_blocks.findMany({
    orderBy: [{ start_at: "asc" }, { id: "asc" }],
    where: { end_at: { gt: from }, professional_id: professionalId, start_at: { lt: to }, branch_id: branchId },
  })).map(mapBlock);
}

// Eliminar o cancelar remove agenda block de forma controlada y consistente
export async function removeScheduleBlock(professionalId, blockId, branchId, actor) {
  const result = await writeSchedule(professionalId, branchId, actor, (client) => client.professional_schedule_blocks.deleteMany({
    where: { id: blockId, professional_id: professionalId, branch_id: branchId },
  }));
  return result.count > 0;
}
