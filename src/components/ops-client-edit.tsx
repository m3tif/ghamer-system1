import { Dialog } from "@/components/dialog";
import { ActionForm, Field, Hidden, TextArea } from "@/components/forms";
import { PhoneField } from "@/components/phone-field";
import { opsClientUpdateAction } from "@/server/actions";
import { opsClientGet } from "@/server/data";
import { OpsContract } from "@/components/ops-contract";

const Lbl = ({ children, req }: { children: string; req?: boolean }) => <span className="mb-1 block text-sm font-medium">{children}{req && <span className="text-burgundy-600"> *</span>}</span>;

/** «تعديل بيانات العميل»: name, business, contact person, city, phones and store links. Shows only to who may edit. */
export async function OpsClientEdit({ uid, opsId, label = "✎ تعديل بيانات العميل" }: { uid: string; opsId: string; label?: string }) {
  const c = await opsClientGet(uid, opsId);
  if (!c) return null;
  return (
    <Dialog trigger={label} title={`تعديل بيانات العميل — ${c.name}`} tone="quiet">
      <ActionForm action={opsClientUpdateAction} submit="حفظ" className="grid gap-4 sm:grid-cols-2">
        <Hidden name="ops_id" value={opsId} />
        <Field label="اسم العميل" name="name" required defaultValue={c.name === "بدون اسم" ? "" : c.name} />
        <Field label="اسم النشاط / المتجر" name="business_name" defaultValue={c.business_name ?? ""} />
        <label className="block"><Lbl req>رقم الجوال</Lbl><PhoneField name="phone" required defaultValue={c.phone ?? ""} /></label>
        <label className="block"><Lbl>رقم تاني (اختياري)</Lbl><PhoneField name="alt_phone" defaultValue={c.alt_phone ?? ""} /></label>
        <label className="block"><Lbl>واتساب (لو مختلف)</Lbl><PhoneField name="whatsapp" defaultValue={c.whatsapp ?? ""} /></label>
        <Field label="الشخص المسؤول" name="contact_person" defaultValue={c.contact_person ?? ""} />
        <Field label="المدينة" name="city" defaultValue={c.city ?? ""} />
        <div className="sm:col-span-2"><TextArea label="رابط المتجر / الموقع (كل رابط في سطر)" name="store_url" rows={2} defaultValue={(c.stores ?? []).join("\n")} /></div>
        <Field label="بداية التعاقد" name="start_date" type="date" defaultValue={c.start_date ?? ""} />
        <Field label="نهاية التعاقد" name="end_date" type="date" defaultValue={c.end_date ?? ""} />
        {c.has_contract && <p className="-mt-2 text-xs text-ink-500 sm:col-span-2">العميل ده ليه عقد عند المالية. التواريخ اللي هنا هي اللي هتظهر للعميل وللفريق، والعقد نفسه مش هيتغير.</p>}
        <p className="text-xs text-ink-500 sm:col-span-2">لو الرقم متسجل على عميل تاني، مش هيتحفظ وهيقولك هو عند مين. رابط المتجر عادي يتكرر.</p>
      </ActionForm>
      <div className="mt-6 border-t border-line pt-4">
        <h3 className="mb-3 text-sm font-bold">العقد</h3>
        <OpsContract uid={uid} opsId={opsId} canUpload />
      </div>
    </Dialog>
  );
}
