export type World = { id: string; name: string; status?: 'draft' | 'created' }

export const areas = {
  home: "主页",
  tasks: "任务",
  history: "修改历史",
  create: "创建世界",
  wiki: "世界",
  space: "空间",
  settings: "设置",
} as const
export type Area = keyof typeof areas
export const settingSections = [
  ["collaboration", "协作设置"],
  ["model", "模型连接"],
  ["protection", "内容保护"],
] as const
export type SettingSection = (typeof settingSections)[number][0]
export const initialItems: Record<Area, string> = {
  home: "worlds",
  tasks: "queue",
  history: "changes",
  create: "draft",
  wiki: "overview",
  space: "overview",
  settings: "collaboration",
}

export type SourceSelection = { start: number; end: number }
export type View = { world: string; area: Area; item: string; expiredLink?: boolean; version?: number; selection?: SourceSelection }

export function directoryFor({ area, item }: View) {
  if (area === "settings") return "settings"
  if (area === "wiki" && item !== "overview" && item !== "timeline")
    return "wiki"
  if (area === "space" && item !== "overview" && item !== "checks")
    return "space"
  return null
}

export function pathFor(world: string, area: Area, item = initialItems[area], version?: number, selection?: SourceSelection) {
  return '#' + (world ? 'world/' + world + '/' : '') + area + '/' + item + (version ? '/v' + version : '') + (version && selection ? '-' + selection.start + '-' + selection.end : '')
}

const realId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function routeFor(hash: string): View {
  const segments = hash.slice(1).split("/")
  const [prefix, worldId] = segments
  const nested = prefix === "world"
  if (prefix === 'wiki' && worldId && realId.test(worldId)) {
    return { world: worldId, area: 'wiki', item: segments[2] && realId.test(segments[2]) ? segments[2] : 'index' }
  }
  const world = nested && worldId && realId.test(worldId) ? worldId : ''
  const [section, item, versionPart] = nested ? segments.slice(2) : segments
  if (!section || !Object.hasOwn(areas, section))
    return { world, area: "home", item: "worlds" }
  const area = section as Area
  const items: Record<Area, readonly string[]> = {
    home: ["worlds", "drafts"],
    tasks: ["queue"],
    history: ["changes"],
    create: ["draft", "notes", "outline"],
    wiki: ["overview", "index", "timeline", "definitions"],
    space: ["overview", "files", "checks"],
    settings: settingSections.map(([key]) => key),
  }
  if (item && (area === 'wiki' || area === 'space') && !world && !items[area].includes(item))
    return { world: '', area: 'home', item: 'worlds', expiredLink: true }
  const fileLink = area === 'space' && item && realId.test(item) && versionPart ? /^v([1-9][0-9]*)(?:-([0-9]+)-([0-9]+))?$/.exec(versionPart) : undefined
  const version = Number(fileLink?.[1])
  const start = Number(fileLink?.[2]), end = Number(fileLink?.[3])
  return {
    world,
    area,
    item: item && (items[area].includes(item) || (['wiki', 'space', 'history', 'tasks'].includes(area) && realId.test(item) && (world || area === 'tasks'))) ? item : initialItems[area],
    version: Number.isSafeInteger(version) ? version : undefined,
    selection: Number.isSafeInteger(start) && Number.isSafeInteger(end) && end > start ? { start, end } : undefined,
  }
}

export function viewTitle(view: View) {
  if (view.area === "settings") return settingSections.find(([key]) => key === view.item)?.[1] ?? areas.settings
  if (view.item === "overview") return areas[view.area]
  if (view.area === "wiki") return view.item === "timeline" ? "时间线" : "Wiki"
  if (view.area === "space") return view.item === "checks" ? "检查" : "资料"
  if (view.area === "home" && view.item === "drafts") return "草案"
  if (view.area === "create")
    return (
      ({ notes: "创建资料", outline: "蓝图" } as Record<string, string>)[
        view.item
      ] ?? "创建世界"
    )
  return areas[view.area]
}
