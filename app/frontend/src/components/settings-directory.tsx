import {useLanguage} from '../language.tsx';
import { SidebarContent, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"
import { pathFor, settingSections, type View } from "@/world"

export function SettingsDirectory({ view, navigate }: { view: View; navigate(path: string): void }) {
  const {t}=useLanguage();
  return <>
    <SidebarHeader className="tree-header"><h2>设置</h2></SidebarHeader>
    <SidebarContent className="navigation-scroll tree-scroll" role="navigation" aria-label="设置">
      <SidebarMenu>
        {settingSections.map(([item, title]) => {
          const href = pathFor(view.world, "settings", item)
          return <SidebarMenuItem key={item}>
            <SidebarMenuButton asChild isActive={view.item === item}>
              <a href={href} aria-current={view.item === item ? "page" : undefined}
                onClick={event => { event.preventDefault(); navigate(href) }}>{item==='language'?t('language'):title}</a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        })}
      </SidebarMenu>
    </SidebarContent>
  </>
}
