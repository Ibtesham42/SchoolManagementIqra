/** Phase 7A transport labels (UI only). */
export const VEHICLE_KIND_LABEL = { BUS: "Bus", MINIBUS: "Minibus", VAN: "Van", CAR: "Car", OTHER: "Other" } as const;
export const OWNERSHIP_LABEL = { OWNED: "School-owned", CONTRACTED: "Contracted" } as const;
export const VEHICLE_STATUS_LABEL = { ACTIVE: "In service", OUT_OF_SERVICE: "Out of service", RETIRED: "Retired" } as const;
export const DOC_TYPE_LABEL = { RC: "Registration certificate (RC)", INSURANCE: "Insurance", FITNESS: "Fitness certificate", PERMIT: "Permit", PUC: "Pollution certificate (PUC)", ROAD_TAX: "Road tax", OTHER: "Other" } as const;
export const DOC_TYPE_SHORT = { RC: "RC", INSURANCE: "Insurance", FITNESS: "Fitness", PERMIT: "Permit", PUC: "PUC", ROAD_TAX: "Road tax", OTHER: "Other" } as const;
export const CREW_ROLE_LABEL = { DRIVER: "Driver", CONDUCTOR: "Conductor", ATTENDANT: "Attendant" } as const;
export const EXPIRY_LABEL = { NO_EXPIRY: "No expiry", VALID: "Valid", EXPIRING: "Expiring soon", EXPIRED: "Expired" } as const;

export const daysText = (daysLeft: number) => (daysLeft < 0 ? `expired ${-daysLeft} day${daysLeft === -1 ? "" : "s"} ago` : daysLeft === 0 ? "expires today" : `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`);
