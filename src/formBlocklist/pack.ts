/**
 * Blocked Senders module: the feature switch and the Blocked Senders admin page. The work happens in the Forms
 * plugin itself, wrapped by privateFormUploads() (see ./wrap.ts and ../formUploads/wrap.ts), so the page talks
 * to routes on the Forms plugin (/_emdash/api/plugins/emdash-forms/coywolf-blocked-senders/*).
 */
import { registerFeatures } from "../core/features.js";
import type { PackModule } from "../core/module.js";
import { FEATURE } from "./lib.js";

export const FEATURES = [
	{
		id: FEATURE,
		label: "Blocked Senders",
		description:
			"Messages sent with your forms from an email address or domain you block never reach your inbox. The sender still sees the form's confirmation, and a copy is kept for 30 days.",
		default: false,
	},
];
registerFeatures(FEATURES);

export function formBlocklistPack(): PackModule {
	return {
		id: "formBlocklist",
		label: "Blocked Senders",
		features: FEATURES,
		adminPages: [{ path: "/blocked-senders", label: "Blocked Senders", icon: "prohibit" }],
	};
}
