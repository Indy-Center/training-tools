import { mdiChartBar, mdiSchool } from '@mdi/js';

/** The tab title for an error page, by status. */
export function errorTitle(status: number): string {
	if (status === 404) return 'Page not found | Training | Indy Center';
	if (status === 403) return 'Not allowed | Training | Indy Center';
	return 'Something went wrong | Training | Indy Center';
}

/** The pages a 404 offers: none signed out, where the pages behind them would only redirect to sign-in. */
export function errorLinks(signedIn: boolean) {
	if (!signedIn) return [];
	return [
		{ label: 'Training', href: '/', icon: mdiSchool },
		{ label: 'Waitlist', href: '/waitlist', icon: mdiChartBar }
	];
}
