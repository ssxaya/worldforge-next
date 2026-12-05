import type { ComponentProps } from "react"
import { Popover as Primitive } from "radix-ui"
import { cn } from "cn"

export const Popover = Primitive.Root
export const PopoverTrigger = Primitive.Trigger

export function PopoverContent({ align = "end", side = "top", sideOffset = 8, className, ...props }: ComponentProps<typeof Primitive.Content>) {
  return <Primitive.Portal>
    <Primitive.Content data-slot="popover-content" align={align} side={side} sideOffset={sideOffset}
      className={cn("z-50 rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none", className)} {...props} />
  </Primitive.Portal>
}
