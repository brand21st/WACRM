import { describe, expect, it } from "vitest";
import { getFlowTemplate } from "./templates";
import { validateFlowForActivation } from "./validate";

describe("talent registration flow template", () => {
  it("activates without asking the participant to type a phone number", () => {
    const template = getFlowTemplate("talent_registration");
    expect(template).not.toBeNull();
    const issues = validateFlowForActivation(
      {
        name: template!.name,
        trigger_type: template!.trigger_type,
        trigger_config: template!.trigger_config as Record<string, unknown>,
        entry_node_id: template!.entry_node_id,
      },
      template!.nodes.map((node) => ({
        node_key: node.node_key,
        node_type: node.node_type,
        config: node.config as Record<string, unknown>,
      })),
    );
    expect(issues.filter((issue) => issue.severity === "error")).toEqual([]);
    const keys = template!.nodes
      .map((node) => (node.config as { var_key?: string }).var_key)
      .filter(Boolean);
    expect(keys).toEqual(["name"]);
    const submit = template!.nodes.find((node) => node.node_key === "submit");
    expect(submit?.node_type).toBe("http_fetch");
    expect((submit?.config as { mode?: string }).mode).toBe("talent_registration");
  });
});
