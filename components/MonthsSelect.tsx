"use client";

import { useState } from "react";

/**
 * The "+N months" picker of the admin Girls table. It is controlled on purpose: React 19 resets
 * an uncontrolled form after a server action, which snapped the choice back to "+1 month" and
 * made a saved +12 look like it had not worked.
 */
export function MonthsSelect({ defaultValue = "1" }: { defaultValue?: string }) {
  const [value, setValue] = useState(defaultValue);
  return (
    <select name="months" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: "auto" }}>
      <option value="1">+1 month</option>
      <option value="3">+3 months</option>
      <option value="12">+12 months</option>
      <option value="0">End</option>
    </select>
  );
}
