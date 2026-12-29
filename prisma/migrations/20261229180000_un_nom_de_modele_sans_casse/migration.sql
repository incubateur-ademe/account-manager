-- Deux modeles dont les noms ne different que par la casse se confondraient dans une liste.
-- L'index porte sur une expression, que schema.prisma ne sait pas declarer.
CREATE UNIQUE INDEX "PlanTemplate_label_sans_casse" ON "PlanTemplate" (lower("label"));
