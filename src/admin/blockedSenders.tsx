/**
 * Blocked Senders page: the addresses and domains whose form messages never reach the inbox, the people who used
 * a form lately (to block one with a click), and the copies of blocked messages, kept for 30 days so a wrong
 * block can be undone. Turning the feature on or off happens on the Features page.
 *
 * The routes live on the Forms plugin, which privateFormUploads() wraps (see src/formBlocklist/wrap.ts).
 */
import { Badge, Banner, Button, Input } from "@cloudflare/kumo";
import { ArrowClockwise, ArrowUUpLeft, Prohibit, Trash } from "@phosphor-icons/react";
import { apiFetch, parseApiResponse } from "emdash/plugin-utils";
import * as React from "react";

import type { BlockRule } from "../formBlocklist/lib.js";
import type { BlockedCopy, RecentSender } from "../formBlocklist/wrap.js";
import { apiGet, apiPost, errorText } from "./api.js";
import { ConfirmDialog } from "./confirm-dialog.js";
import { AdminLink, DocsLink, FeaturesLink, Loading, PageHeader, softDisabled } from "./page.js";
import { SettingsSection, SetupCard } from "./settings-ui.js";
import { useToast } from "./toast.js";

const API = "/_emdash/api/plugins/emdash-forms/coywolf-blocked-senders";
const SUBMISSIONS = "/plugins/emdash-forms/submissions";

const post = apiPost(API);
const get = apiGet(API);

interface Status {
	enabled: boolean;
	readable: boolean;
	rules: BlockRule[];
	keepDays: number;
}

interface BlockedPage {
	items: BlockedCopy[];
	total: number;
	cursor: string | null;
}

const when = (iso: string, timeStyle?: "short") => {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", ...(timeStyle && { timeStyle }) });
};
/** Shown in a section whose list didn't load; the reason is in the banner at the top. */
const NotLoaded = () => <p className="text-sm text-kumo-subtle">Couldn't load this list. Select Refresh to try again.</p>;

/**
 * After `button`'s row left the page: the keyboard focus goes to its section's heading, not the top of the page.
 * Whether the row left is read after React has committed the change (a timer set by the handler could run first, and
 * the focus was then lost). `busy` false with the button still there: nothing left, so the focus stays.
 */
function useKeepFocus(busy: boolean) {
	const pending = React.useRef<{ button: Element; headingId: string } | null>(null);
	React.useEffect(() => {
		const waiting = pending.current;
		if (!waiting) return;
		if (waiting.button.isConnected) {
			if (!busy) pending.current = null;
			return;
		}
		pending.current = null;
		// After a closing dialog has put the focus back.
		setTimeout(() => {
			const heading = document.getElementById(waiting.headingId);
			if (!heading) return;
			heading.tabIndex = -1;
			heading.focus();
		}, 0);
	});
	return (button: Element | null, headingId: string) => {
		pending.current = button && { button, headingId };
	};
}

const messages = (n: number) => `${n} ${n === 1 ? "message" : "messages"}`;

function BlockList(props: { rules: BlockRule[]; busy: boolean; onAdd: (value: string) => Promise<string | null>; onRemove: (value: string) => void }) {
	const [value, setValue] = React.useState("");
	const [error, setError] = React.useState<string | null>(null);
	const submit = async (event: React.FormEvent) => {
		event.preventDefault();
		if (props.busy) return;
		const problem = await props.onAdd(value);
		setError(problem);
		if (!problem) setValue("");
	};
	return (
		<SettingsSection
			id="cw-blocked-list"
			title="Block list"
			description="A domain covers every address at it, and its subdomains. An address covers its + variations. The email fields of a form are checked."
		>
			<form className="space-y-3" onSubmit={(e) => void submit(e)}>
				<div style={{ maxWidth: 420 }}>
					<Input
						label="Email address or domain"
						placeholder="sam@example.com or example.com"
						autoComplete="off"
						spellCheck={false}
						value={value}
						error={error ?? undefined}
						onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
							setValue(e.target.value);
							setError(null);
						}}
					/>
				</div>
				<Button type="submit" variant="primary" disabled={props.busy || !value.trim()}>
					Block
				</Button>
			</form>
			{props.rules.length === 0 ? (
				<p className="text-sm text-kumo-subtle">Nobody is blocked yet.</p>
			) : (
				<ul className="text-sm" aria-label="Blocked addresses and domains">
					{props.rules.map((rule) => (
						<li key={rule.value} className="flex items-center justify-between gap-4 border-b border-kumo-line py-2">
							<div className="min-w-0">
								<span className="font-medium" style={{ overflowWrap: "anywhere" }}>
									{rule.value}
								</span>{" "}
								<Badge variant="secondary">{rule.type === "domain" ? "Domain" : "Address"}</Badge>
								{rule.addedAt && <div className="text-kumo-subtle">Added {when(rule.addedAt)}</div>}
							</div>
							<Button variant="ghost" size="sm" {...softDisabled(props.busy)} aria-label={`Unblock ${rule.value}`} onClick={() => props.onRemove(rule.value)}>
								Unblock
							</Button>
						</li>
					))}
				</ul>
			)}
		</SettingsSection>
	);
}

function RecentSenders(props: { items: RecentSender[] | null; failed: boolean; busy: boolean; onBlock: (value: string) => void }) {
	return (
		<SettingsSection
			id="cw-blocked-recent"
			title="Recent senders"
			description={
				<>
					People who sent a message with a form lately, newest first. Blocking someone doesn't change the messages you already have: delete those in{" "}
					<AdminLink to={SUBMISSIONS}>Submissions</AdminLink>.
				</>
			}
		>
			{props.items === null && props.failed ? (
				<NotLoaded />
			) : props.items === null ? (
				<Loading className="" label="Loading recent senders…" />
			) : props.items.length === 0 ? (
				<p className="text-sm text-kumo-subtle">No messages with an email address yet.</p>
			) : (
				<ul className="text-sm" aria-label="Recent senders">
					{props.items.map((sender) => (
						<li key={sender.address} className="flex flex-wrap items-start justify-between gap-4 border-b border-kumo-line py-3">
							<div className="min-w-0" style={{ flex: "1 1 260px" }}>
								<div className="font-medium" style={{ overflowWrap: "anywhere" }}>
									{sender.address}
								</div>
								<div className="text-kumo-subtle">
									{messages(sender.messages)} · {sender.formName} · {when(sender.lastAt, "short")}
								</div>
								<div className="text-kumo-subtle" style={{ overflowWrap: "anywhere" }}>
									{sender.preview}
								</div>
							</div>
							<div className="flex flex-wrap gap-2">
								{sender.blockedBy ? (
									<Badge variant="secondary">Blocked by {sender.blockedBy}</Badge>
								) : (
									<>
										<Button variant="secondary" size="sm" icon={<Prohibit />} {...softDisabled(props.busy)} aria-label={`Block the address ${sender.address}`} onClick={() => props.onBlock(sender.address)}>
											Block address
										</Button>
										{sender.domain && (
											<Button variant="secondary" size="sm" {...softDisabled(props.busy)} aria-label={`Block everyone at ${sender.domain}`} onClick={() => props.onBlock(sender.domain!)}>
												Block {sender.domain}
											</Button>
										)}
									</>
								)}
							</div>
						</li>
					))}
				</ul>
			)}
		</SettingsSection>
	);
}

function BlockedMessages(props: {
	page: BlockedPage | null;
	failed: boolean;
	keepDays: number;
	busy: boolean;
	loadingMore: boolean;
	onMore: () => void;
	onRestore: (item: BlockedCopy) => void;
	onDelete: (item: BlockedCopy) => void;
}) {
	const { page } = props;
	return (
		<SettingsSection
			id="cw-blocked-messages"
			title={page?.total ? `Blocked messages (${page.total})` : "Blocked messages"}
			description={`A copy of each blocked message is kept for ${props.keepDays} days (less when the form keeps its submissions for less), then deleted with its files. If a block was wrong, move the message to the form's submissions. That sends no email.`}
		>
			{page === null && props.failed ? (
				<NotLoaded />
			) : page === null ? (
				<Loading className="" label="Loading blocked messages…" />
			) : page.items.length === 0 ? (
				<p className="text-sm text-kumo-subtle">No blocked messages.</p>
			) : (
				<>
					<ul className="text-sm" aria-label="Blocked messages">
						{page.items.map((item) => (
							<li key={item.id} className="space-y-3 border-b border-kumo-line py-3">
								<div className="flex flex-wrap items-start justify-between gap-4">
									<div className="min-w-0" style={{ flex: "1 1 260px" }}>
										<div className="font-medium" style={{ overflowWrap: "anywhere" }}>
											{item.address}
										</div>
										<div className="text-kumo-subtle">
											{item.formName} · {when(item.createdAt, "short")} · blocked by {item.rule}
										</div>
										{item.expiresAt && <div className="text-kumo-subtle">Will be deleted on {when(item.expiresAt)}</div>}
									</div>
									<div className="flex flex-wrap gap-2">
										{item.formExists && (
											<Button variant="secondary" size="sm" icon={<ArrowUUpLeft />} {...softDisabled(props.busy)} aria-label={`Move the message from ${item.address} to Submissions`} onClick={() => props.onRestore(item)}>
												Move to Submissions
											</Button>
										)}
										<Button variant="ghost" size="sm" icon={<Trash />} {...softDisabled(props.busy)} aria-label={`Delete the message from ${item.address}`} onClick={() => props.onDelete(item)}>
											Delete
										</Button>
									</div>
								</div>
								<details>
									<summary className="cursor-pointer" style={{ display: "list-item" }}>
										Show the message
									</summary>
									<dl className="mt-2 space-y-2">
										{item.fields.map((field, i) => (
											<div key={i}>
												<dt className="text-kumo-subtle">{field.label}</dt>
												<dd style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{field.value}</dd>
											</div>
										))}
										{item.files.length > 0 && (
											<div>
												<dt className="text-kumo-subtle">Files</dt>
												<dd style={{ overflowWrap: "anywhere" }}>{item.files.join(", ")}</dd>
											</div>
										)}
									</dl>
								</details>
							</li>
						))}
					</ul>
					{page.cursor && (
						<Button variant="secondary" disabled={props.loadingMore} onClick={props.onMore}>
							{props.loadingMore ? "Loading…" : "Show more"}
						</Button>
					)}
				</>
			)}
		</SettingsSection>
	);
}

export function BlockedSendersPage() {
	const toast = useToast();
	const [status, setStatus] = React.useState<Status | null>(null);
	const [missing, setMissing] = React.useState(false);
	const [recent, setRecent] = React.useState<RecentSender[] | null>(null);
	const [blocked, setBlocked] = React.useState<BlockedPage | null>(null);
	const [error, setError] = React.useState<string | null>(null);
	const [busy, setBusy] = React.useState(false);
	const [loadingMore, setLoadingMore] = React.useState(false);
	const [deleting, setDeleting] = React.useState<BlockedCopy | null>(null);
	const [deleteError, setDeleteError] = React.useState<string | null>(null);
	const deleteButton = React.useRef<Element | null>(null);
	const keepFocus = useKeepFocus(busy);

	const loadRecent = React.useCallback(async () => setRecent((await get<{ items: RecentSender[] }>("recent", "Couldn't load recent senders")).items), []);
	const load = React.useCallback(async () => {
		setError(null);
		try {
			const response = await apiFetch(`${API}/status`);
			if (response.status === 404) {
				setMissing(true);
				return;
			}
			setStatus(await parseApiResponse<Status>(response, "Couldn't load the block list"));
			await Promise.all([loadRecent(), get<BlockedPage>("blocked/list", "Couldn't load the blocked messages").then(setBlocked)]);
		} catch (cause) {
			setError(errorText(cause, "Couldn't load Blocked Senders"));
		}
	}, [loadRecent]);

	React.useEffect(() => {
		void load();
	}, [load]);

	/** Change the list; returns what went wrong, if anything. */
	const change = async (route: "rules/add" | "rules/remove", value: string, done: (added?: string) => string): Promise<string | null> => {
		if (busy) return null;
		const button = document.activeElement;
		setBusy(true);
		try {
			const result = await post<{ added?: string; rules: BlockRule[] }>(route, { value }, "Couldn't change the block list");
			setStatus((cur) => (cur ? { ...cur, rules: result.rules } : cur));
			toast.success(done(result.added));
			// Which senders are covered changed too; a failure here only leaves the old labels.
			await loadRecent().catch(() => undefined);
			keepFocus(button, route === "rules/add" ? "cw-blocked-recent" : "cw-blocked-list");
			return null;
		} catch (cause) {
			return errorText(cause, "Couldn't change the block list");
		} finally {
			setBusy(false);
		}
	};
	const add = (value: string) => change("rules/add", value, (added) => `Blocked ${added ?? value}`);
	const fromButton = async (run: Promise<string | null>) => {
		const problem = await run;
		if (problem) toast.error("The block list didn't change", problem);
	};

	const dropCopy = (id: string) => setBlocked((cur) => (cur ? { ...cur, items: cur.items.filter((i) => i.id !== id), total: Math.max(0, cur.total - 1) } : cur));

	const restore = async (item: BlockedCopy) => {
		if (busy) return;
		const button = document.activeElement;
		setBusy(true);
		try {
			await post("blocked/restore", { id: item.id }, "Couldn't move the message");
			dropCopy(item.id);
			keepFocus(button, "cw-blocked-messages");
			toast.success("Moved to Submissions", `${item.rule} is still blocked. Unblock it to get the next message.`);
			await loadRecent().catch(() => undefined);
		} catch (cause) {
			toast.error("Couldn't move the message", errorText(cause, "Try again."));
		} finally {
			setBusy(false);
		}
	};

	const remove = async () => {
		if (!deleting) return;
		setBusy(true);
		setDeleteError(null);
		try {
			await post("blocked/delete", { id: deleting.id }, "Couldn't delete the message");
			dropCopy(deleting.id);
			setDeleting(null);
			keepFocus(deleteButton.current, "cw-blocked-messages");
			toast.success("Message deleted");
		} catch (cause) {
			setDeleteError(errorText(cause, "Couldn't delete the message"));
		} finally {
			setBusy(false);
		}
	};

	const more = async () => {
		if (!blocked?.cursor) return;
		setLoadingMore(true);
		try {
			const next = await get<BlockedPage>(`blocked/list?cursor=${encodeURIComponent(blocked.cursor)}`, "Couldn't load more");
			setBlocked((cur) => {
				const seen = new Set(cur?.items.map((i) => i.id));
				return { ...next, items: [...(cur?.items ?? []), ...next.items.filter((i) => !seen.has(i.id))] };
			});
		} catch (cause) {
			toast.error("Couldn't load more", errorText(cause, "Try again."));
		} finally {
			setLoadingMore(false);
		}
	};

	const header = (
		<PageHeader
			title="Blocked Senders"
			actions={
				!missing && (
					<Button variant="secondary" icon={<ArrowClockwise />} onClick={() => void load()}>
						Refresh
					</Button>
				)
			}
			description="Stop form messages from an email address or a whole domain. The sender still sees the form's confirmation, but nothing is emailed and the message doesn't show in Submissions."
		/>
	);

	if (missing) {
		return (
			<div className="space-y-6">
				{header}
				<SetupCard
					title="Set up Blocked Senders"
					description={
						<>
							Blocked Senders works with EmDash's Forms plugin. In astro.config.mjs, wrap it with <code>privateFormUploads(formsPlugin())</code> (imported from @coywolf/emdash) and
							deploy. You don't need Private Form Uploads itself. See <DocsLink doc="blocked-senders">the Blocked Senders docs</DocsLink>.
						</>
					}
				/>
			</div>
		);
	}

	return (
		<div className="space-y-6">
			{header}
			{error && <Banner variant="error" role="alert" description={error} />}
			{!status && !error && <Loading />}
			{status && !status.readable && (
				<Banner
					variant="error"
					role="alert"
					title="Nobody is blocked right now"
					description={
						<>
							The Forms plugin couldn't read the block list from the site's database, so every message is delivered. Check that the D1 binding is named DB, or name it in{" "}
							<code>{'privateFormUploads(formsPlugin(), { database: "…" })'}</code>.
						</>
					}
				/>
			)}
			{status?.readable && !status.enabled && (
				<Banner
					variant="alert"
					title="Blocked Senders is off"
					description={
						<>
							Every message is delivered. Turn on Blocked Senders on <FeaturesLink /> to use the list below.
						</>
					}
				/>
			)}
			{status && (
				<>
					<BlockList rules={status.rules} busy={busy} onAdd={add} onRemove={(value) => void fromButton(change("rules/remove", value, () => `Unblocked ${value}`))} />
					<RecentSenders items={recent} failed={error !== null} busy={busy} onBlock={(value) => void fromButton(add(value))} />
					<BlockedMessages
						page={blocked}
						failed={error !== null}
						keepDays={status.keepDays}
						busy={busy}
						loadingMore={loadingMore}
						onMore={() => void more()}
						onRestore={(item) => void restore(item)}
						onDelete={(item) => {
							if (busy) return;
							deleteButton.current = document.activeElement;
							setDeleteError(null);
							setDeleting(item);
						}}
					/>
				</>
			)}
			<ConfirmDialog
				open={deleting !== null}
				onClose={() => setDeleting(null)}
				title="Delete this message?"
				description={`The message from ${deleting?.address ?? "this sender"} and its files are deleted now. They can't be recovered.`}
				confirmLabel="Delete message"
				pendingLabel="Deleting…"
				isPending={busy}
				error={deleteError}
				onConfirm={() => void remove()}
			/>
		</div>
	);
}
