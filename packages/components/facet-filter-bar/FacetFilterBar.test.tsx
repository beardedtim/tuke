import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { TukeStyleProvider } from "../tuke-style-provider/TukeStyleProvider";
import { FacetFilterBar, type FacetGroup } from "./FacetFilterBar";

describe("FacetFilterBar", () => {
  it("renders filter groups, toggles selections, clears all filters, and passes axe", async () => {
    const selections: Array<[string, string | null]> = [];
    let cleared = 0;

    const emptyScreen = await render(
      <TukeStyleProvider>
        <FacetFilterBar groups={[]} onSelect={() => {}} />
      </TukeStyleProvider>,
    );
    expect(emptyScreen.container.querySelectorAll("button").length).toBe(0);

    const groups: readonly FacetGroup[] = [
      {
        key: "period",
        label: "Period",
        selectedValue: "early",
        options: [
          { value: "early", label: "Early", count: 14 },
          { value: "later", label: "Later", count: 8 },
        ],
      },
      {
        key: "empty-group",
        label: "Ignored",
        selectedValue: null,
        options: [],
      },
    ];

    const wrapBar = (nextGroups: readonly FacetGroup[]) => (
      <TukeStyleProvider>
        <FacetFilterBar
          groups={nextGroups}
          onSelect={(groupKey, value) => selections.push([groupKey, value])}
          onClearAll={() => {
            cleared++;
          }}
        />
      </TukeStyleProvider>
    );

    await emptyScreen.rerender(wrapBar(groups));

    // Empty option groups are omitted completely
    expect(emptyScreen.getByText("Ignored").query()).toBeNull();
    await expect
      .element(emptyScreen.getByRole("button", { name: "Early (14)" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(emptyScreen.getByRole("button", { name: "Later (8)" }))
      .toHaveAttribute("aria-pressed", "false");

    // Clicking selected option toggles it off (null)
    await userEvent.click(
      emptyScreen.getByRole("button", { name: "Early (14)" }),
    );
    // Clicking unselected option selects it
    await userEvent.click(
      emptyScreen.getByRole("button", { name: "Later (8)" }),
    );
    expect(selections).toEqual([
      ["period", null],
      ["period", "later"],
    ]);

    await userEvent.click(
      emptyScreen.getByRole("button", { name: "Clear filters" }),
    );
    expect(cleared).toBe(1);

    const results = await axe.run(emptyScreen.container);
    expect(results.violations).toEqual([]);

    // Unselected options without counts hide "Clear filters"
    await emptyScreen.rerender(
      wrapBar([
        {
          key: "topic",
          label: "Topic",
          selectedValue: null,
          options: [{ value: "prayer", label: "Prayer" }],
        },
      ]),
    );
    await expect
      .element(emptyScreen.getByRole("button", { name: "Prayer" }))
      .toHaveAttribute("aria-pressed", "false");
    expect(
      emptyScreen.getByRole("button", { name: "Clear filters" }).query(),
    ).toBeNull();
  });
});
