import { z } from "zod";

/** Phase 8A-M1: the public /verify form. Length-capped before normalization; the format itself is checked offline. */
export const verifyCodeSchema = z.object({ code: z.string().trim().min(1, "Enter the code printed on the document.").max(64, "That is longer than a verification code.") }).strict();
