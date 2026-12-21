import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { Checkbox } from "@/components/ui/checkbox"

describe("checkbox", () => {
  afterEach(() => {
    cleanup()
  })

  it("renders an outlined field surface when unchecked instead of a filled disabled-looking box", () => {
    render(<Checkbox aria-label="Enable" />)

    const checkbox = screen.getByRole("checkbox", { name: "Enable" })
    expect(checkbox).toHaveClass("border-border", "bg-field")
    expect(checkbox).not.toHaveClass("border-transparent", "bg-input/90")
  })

  it("fills with the primary color and shows the checkmark when checked", async () => {
    const interaction = userEvent.setup()
    render(<Checkbox aria-label="Enable" />)

    const checkbox = screen.getByRole("checkbox", { name: "Enable" })
    await interaction.click(checkbox)

    expect(checkbox).toHaveAttribute("aria-checked", "true")
    expect(checkbox).toHaveClass(
      "data-checked:border-primary",
      "data-checked:bg-primary"
    )
  })
})
