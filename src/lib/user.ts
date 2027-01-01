import { VATUSA_DIVISION_ID } from '$lib/config';

/**
 * A signed-in member, from identity's claims about them
 * (`src/lib/server/identity.ts` maps them). Identity leaves out what VATSIM or
 * the member never gave, and a blank counts as left out, so everything but the
 * CID can be null.
 */
export type User = {
	/** VATSIM CID. */
	cid: string;
	/** Identity's name for them: their preferred name, else their first and last. */
	name: string | null;
	/** VATSIM's short controller rating code, such as `S2`. */
	rating: string | null;
	/** VATSIM's id for their division, such as `USA`. */
	division: string | null;
	/** Their VATSIM email. */
	email: string | null;
	operatingInitials: string | null;
	/** The Discord account they linked on their Indy Center profile, by its id. */
	discordId: string | null;
};

export type Session = {
	user: User;
	/** `app:permission` strings, such as `training:admin`. */
	roles: string[];
};

/** What to call them: their name, or their CID when identity has none. */
export function displayName(user: User): string {
	return user.name ?? user.cid;
}

/** Short ATC rating (e.g. "S2"), or undefined when VATSIM didn't supply one. */
export function atcRating(user: User): string | undefined {
	return user.rating ?? undefined;
}

/** VATSIM's ids for the rating codes identity gives. */
const RATING_IDS = new Map([
	['OBS', 1],
	['S1', 2],
	['S2', 3],
	['S3', 4],
	['C1', 5],
	['C3', 7],
	['I1', 8],
	['I3', 10],
	['SUP', 11],
	['ADM', 12]
]);

/** VATSIM's id for a rating code such as `S2`, or null for one it doesn't know. */
export function ratingId(code: string): number | null {
	return RATING_IDS.get(code) ?? null;
}

/** VATSIM's id for their rating, or null when it is unknown. */
export function atcRatingId(user: User): number | null {
	return ratingId(user.rating ?? '');
}

/** True when VATSIM places them in the VATUSA division. False when it didn't say. */
export function isVatusaMember(user: User): boolean {
	return user.division?.toUpperCase() === VATUSA_DIVISION_ID;
}

/** The VATSIM email identity holds for them, or undefined when it has none. */
export function email(user: User): string | undefined {
	return user.email ?? undefined;
}

/** Two-letter operating initials, once a user has been assigned some. */
export function operatingInitials(user: User): string | undefined {
	return user.operatingInitials ?? undefined;
}
