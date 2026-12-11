import { Card } from "../components/Card.js";
import { PageHeader } from "../layout/PageHeader.js";
import "./SettingsPage.css";

/** The Settings route (/settings): the billing details on every invoice (SR-7, #1137). Nothing is saved: the demo has no backend. */
export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" subtitle="Billing details printed on every invoice" />
      <Card className="settings__form">
        <label className="settings__field">
          <span className="settings__label">Company name</span>
          <input className="settings__input" name="company" defaultValue="Ledgerly Inc." />
        </label>
        <label className="settings__field">
          <span className="settings__label">Payment terms (days)</span>
          <input className="settings__input" name="terms" type="number" min={0} defaultValue={30} />
        </label>
      </Card>
    </>
  );
}
