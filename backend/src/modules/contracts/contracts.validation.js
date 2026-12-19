import { z } from "zod";
import { optionCode } from "../../shared/http/option-code.js";

export const createDraftSchema = z.object({
  kind: z.enum(["ORIGINAL", "AMENDMENT"]),
  amendsContractId: z.string().uuid().optional(),
  effectiveStartDate: z.string().date().optional(),
  termsSummary: z.string().trim().max(5000).optional(),
  contractType: optionCode().optional(), // V2.1 Phase C: configurable list
});

export const updateDraftSchema = z.object({
  effectiveStartDate: z.string().date().optional(),
  termsSummary: z.string().trim().max(5000).optional(),
  contractType: optionCode().optional(),
});

export const transitionSchema = z.object({
  status: z.enum(["SUPERSEDED", "EXPIRED", "TERMINATED"]),
});
