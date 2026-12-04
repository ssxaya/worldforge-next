import type { ReactNode } from "react"
import type { LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"

export function NavigationSheet({
  open,
  onOpenChange,
  label,
  title,
  icon: Icon,
  children,
  triggerClassName = "mobile-directory",
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  label: string
  title: string
  icon: LucideIcon
  children: ReactNode
  triggerClassName?: string
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={triggerClassName}
          aria-label={label}
        >
          <Icon />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        className="mobile-drawer"
        showCloseButton={false}
      >
        <SheetTitle className="sr-only">{title}</SheetTitle>
        <SheetDescription className="sr-only">
          选择要在工作区打开的页面
        </SheetDescription>
        {children}
        <SheetClose asChild>
          <Button variant="ghost" className="mx-2 mb-2">
            关闭
          </Button>
        </SheetClose>
      </SheetContent>
    </Sheet>
  )
}
