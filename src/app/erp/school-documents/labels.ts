import { SCHOOL_DOCUMENT_CATEGORIES, SCHOOL_DOCUMENT_CATEGORY_LABEL } from "@/modules/schooldocs/schooldocs.schemas";

export const CATEGORY_OPTIONS = SCHOOL_DOCUMENT_CATEGORIES.map((c) => ({ value: c, label: SCHOOL_DOCUMENT_CATEGORY_LABEL[c] }));
export const STATUS_LABEL = { CURRENT: "Current", SUPERSEDED: "Replaced", ARCHIVED: "Archived" } as const;
export const categoryText = (category: keyof typeof SCHOOL_DOCUMENT_CATEGORY_LABEL, label: string | null) => (category === "OTHER" && label ? label : SCHOOL_DOCUMENT_CATEGORY_LABEL[category]);
