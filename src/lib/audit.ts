import type { AuditInput } from "@/core/audit";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

function toJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (value === undefined) {
    return Prisma.DbNull;
  }
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function ecrire(input: AuditInput): Promise<void> {
  return prisma.auditEvent
    .create({
      data: {
        actorKind: input.actorKind,
        actorUsername: input.actorUsername ?? null,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        correlationId: input.correlationId ?? null,
        before: toJson(input.before),
        after: toJson(input.after),
        result: input.result,
      },
    })
    .then(() => undefined)
    .catch((error: unknown) => {
      console.error("[audit] écriture du journal impossible", {
        action: input.action,
        targetType: input.targetType,
        error,
      });
    });
}

/**
 * Volontairement sans await : une panne d'écriture du journal ne doit jamais
 * faire échouer l'action métier qu'il est censé documenter.
 */
export function audit(input: AuditInput): void {
  void ecrire(input);
}

/**
 * La même écriture, attendue, pour une trace posée juste avant que le processus ne ferme
 * sa connexion : la fin d'une collecte, que la ligne de commande suit d'une déconnexion
 * qui l'emporterait. Une panne reste avalée, pour la même raison qu'au-dessus.
 */
export function auditAttendu(input: AuditInput): Promise<void> {
  return ecrire(input);
}
