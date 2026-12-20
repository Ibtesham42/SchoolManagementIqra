import { ArrowDown, ArrowUp, EyeOff, ExternalLink, Trash2 } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { MENU_MAX_ITEMS_PER_LOCATION } from "@/modules/cms/cms.rules";
import { listMenuForEdit } from "@/modules/cms/cms-gallery.service";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { SelectField, TextField } from "@/components/erp/form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { createMenuItemAction, deleteMenuItemAction, moveMenuItemAction, updateMenuItemAction } from "../actions";
import { websiteAccess } from "../access";
import { BackLink } from "../back-link";
import { Check } from "../fields";
import { InlineAction } from "../inline-action";

export const metadata = { title: "Website menus" };

type Item = Awaited<ReturnType<typeof listMenuForEdit>>[number];
const LOCATIONS = [
  { key: "HEADER", label: "Header menu", text: "The main links at the top of every page." },
  { key: "FOOTER", label: "Footer links", text: "Links at the bottom of every page." },
] as const;
const LINK_HINT = "A page path such as /admissions, or an https:, mailto: or tel: link.";

/** Phase 8B-M3 — header and footer menus (two levels). Changes go live at once, so they need publishing rights (P8-O7). */
export default async function WebsiteMenusPage() {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const menus = await Promise.all(LOCATIONS.map((l) => listMenuForEdit(ctx, l.key)));

  return (
    <div className="grid gap-4">
      <BackLink href="/erp/website">Website</BackLink>
      <PageHeader title="Menus" description={a.publish ? "Changes appear on the website at once." : "Menu changes go live at once, so only staff with publishing rights can change them."} />
      {LOCATIONS.map((loc, li) => {
        const items = menus[li]!;
        const tops = items.filter((i) => !i.parentId);
        const childrenOf = (id: string) => items.filter((i) => i.parentId === id);
        const parentOptions = [{ value: "", label: "Top level" }, ...tops.map((t) => ({ value: t.id, label: `Under “${t.label}”` }))];
        const row = (it: Item, siblings: Item[], idx: number) => (
          <div className="grid gap-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-center gap-2 font-medium">
                {it.label}
                <span className="text-sm font-normal text-muted-foreground">{it.href}</span>
                {it.openInNewTab && <ExternalLink className="size-4" aria-label="Opens in a new tab" />}
                {!it.isVisible && (
                  <Badge variant="outline">
                    <EyeOff aria-hidden="true" /> Hidden
                  </Badge>
                )}
              </span>
              {a.publish && (
                <div className="flex flex-wrap items-center gap-1">
                  {idx > 0 && (
                    <InlineAction action={moveMenuItemAction} fields={{ id: it.id, direction: "up" }} size="icon" label={`Move “${it.label}” up`}>
                      <ArrowUp aria-hidden="true" />
                    </InlineAction>
                  )}
                  {idx < siblings.length - 1 && (
                    <InlineAction action={moveMenuItemAction} fields={{ id: it.id, direction: "down" }} size="icon" label={`Move “${it.label}” down`}>
                      <ArrowDown aria-hidden="true" />
                    </InlineAction>
                  )}
                  <ConfirmAction label="Remove" variant="destructive" icon={<Trash2 aria-hidden="true" />} title={`Remove “${it.label}”?`} description="It disappears from the website menu at once, with any links under it." confirmLabel="Remove" action={deleteMenuItemAction} fields={{ id: it.id }} />
                </div>
              )}
            </div>
            {a.publish && (
              <details>
                <summary className="flex min-h-11 cursor-pointer items-center text-sm underline pointer-fine:min-h-9">Edit “{it.label}”</summary>
                <ActionForm action={updateMenuItemAction} submit="Save link" variant="outline" keep className="mt-2 grid gap-3">
                  <input type="hidden" name="id" value={it.id} />
                  <TextField id={`label-${it.id}`} label="Label" name="label" defaultValue={it.label} maxLength={60} required />
                  <TextField id={`href-${it.id}`} label="Link" name="href" defaultValue={it.href} maxLength={500} required hint={LINK_HINT} />
                  <SelectField id={`parent-${it.id}`} label="Position" name="parentId" defaultValue={it.parentId ?? ""} options={parentOptions.filter((o) => o.value !== it.id)} />
                  <Check id={`vis-${it.id}`} label="Show on the website" name="isVisible" defaultChecked={it.isVisible} />
                  <Check id={`tab-${it.id}`} label="Open in a new tab" name="openInNewTab" defaultChecked={it.openInNewTab} />
                </ActionForm>
              </details>
            )}
          </div>
        );
        return (
          <Card key={loc.key}>
            <CardHeader>
              <CardTitle>
                <h2>{loc.label}</h2>
              </CardTitle>
              <CardDescription>
                {loc.text} {items.length} of {MENU_MAX_ITEMS_PER_LOCATION} links used.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {tops.length === 0 ? (
                <p className="text-sm text-muted-foreground">No links yet.</p>
              ) : (
                <ol className="grid gap-2">
                  {tops.map((t, i) => (
                    <li key={t.id} className="grid gap-2">
                      {row(t, tops, i)}
                      {childrenOf(t.id).length > 0 && (
                        <ol className="ml-4 grid gap-2 border-l pl-3" aria-label={`Links under ${t.label}`}>
                          {childrenOf(t.id).map((c, ci, all) => (
                            <li key={c.id}>{row(c, all, ci)}</li>
                          ))}
                        </ol>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              {a.publish && items.length < MENU_MAX_ITEMS_PER_LOCATION && (
                <ActionForm action={createMenuItemAction} submit="Add link" className="grid gap-3 rounded-lg border border-dashed p-3">
                  <input type="hidden" name="location" value={loc.key} />
                  <h3 className="font-medium">Add a link</h3>
                  <TextField id={`new-label-${loc.key}`} label="Label" name="label" maxLength={60} required />
                  <TextField id={`new-href-${loc.key}`} label="Link" name="href" maxLength={500} required hint={LINK_HINT} />
                  <SelectField id={`new-parent-${loc.key}`} label="Position" name="parentId" options={parentOptions} />
                  <Check id={`new-vis-${loc.key}`} label="Show on the website" name="isVisible" defaultChecked />
                  <Check id={`new-tab-${loc.key}`} label="Open in a new tab" name="openInNewTab" />
                </ActionForm>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
