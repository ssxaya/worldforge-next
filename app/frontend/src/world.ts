export const worldTitle = "法师塔"
export type World = { id: string; name: string; notes: string }
export const emptyWorld: World = { id: "", name: "我的世界", notes: "" }
const worldIdentity = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
export const sampleWorld: World = {
  id: "tower",
  name: worldTitle,
  notes: "围绕星钟、夜课与巡值展开的世界。",
}

export const articles = {
  clock: {
    name: "星钟室",
    section: "塔内设施",
    kind: "设施",
    location: "法师塔上层",
    related: ["greenhouse", "watch"],
    text: `星钟室悬在法师塔上层的拱廊尽头。室中央没有钟针，只有一圈刻着星名的铜环。入夜之后，铜环会循着当晚第一颗升起的星转动，塔中的夜课和巡值都以它为准。

## 报时与校准

银砂漏完时，星钟低鸣一次。值夜人记下鸣响的刻数，对照窗边的观测刻度。遇到连续阴天，暂时使用上一晚的校准记录。

## 借用规则

外来研究者可在夜课结束后申请观测。铜环开始转动时，室内只保留窗边一盏灯，避免遮住观测刻度。登塔登记由[夜巡会](#wiki/watch)负责。`,
  },
  greenhouse: {
    name: "露台温室",
    section: "塔内设施",
    kind: "设施",
    location: "法师塔南露台",
    related: ["clock"],
    text: `南露台的温室收集屋檐滴下的夜露。靠东的玻璃下放着一排月苔，天色暗下来后才会慢慢舒展。

## 开放时段

学徒可以在第一声星钟后进入温室。露盆由昨夜的值夜人更换。`,
  },
  watch: {
    name: "夜巡会",
    section: "组织",
    kind: "组织",
    location: "法师塔一层",
    related: ["clock"],
    text: `夜巡会负责夜间登记和轮值。成员由留塔学徒与两名常驻导师组成。

## 交接

下一班在一层收齐钥匙与观测记录，随后到[星钟室](#wiki/clock)确认当夜读数。`,
  },
} as const

export type ArticleId = keyof typeof articles

export const sources = {
  night: {
    name: "星钟值夜手记.md",
    folder: "观测记录",
    text: `## 第十三夜

夜课之后雾气渐重。铜环转过半格后停住，值夜人改用昨夜的校准记录。

## 值夜交接

- 阴天若看不到第一颗星，先核对上一晚的校准记录。
- 铜环停转或读数异常时，在一层值夜簿写明刻数与天气。
- 其他观测者可以继续记录时间，暂缓重新校准星钟。

> 待补：把异常读数的处理步骤写进星钟室 Wiki。`,
  },
  schedule: {
    name: "夜巡轮值表.md",
    folder: "观测记录",
    text: `## 今晚轮值

- 上半夜：莱因，负责一层登记。
- 下半夜：缇娅，负责抄录星钟读数。`,
  },
  inventory: {
    name: "温室露盆清单.md",
    folder: "设施资料",
    text: `## 南露台

为月苔保留三只浅露盆。上层露盆在第一声星钟后更换。`,
  },
} as const

export type SourceId = keyof typeof sources
export const articleIds = Object.keys(articles) as ArticleId[]
export const sourceIds = Object.keys(sources) as SourceId[]
export const proposedText =
  "银砂漏完后，值夜人记下星钟刻数并校对观测标记。阴天没有观测到第一颗星时，沿用上一晚的校准记录。若铜环停转或读数异常，将刻数与天气登记在一层值夜簿，暂缓重新校准。"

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
export const settingSections = [["collaboration", "协作设置"], ["creation", "世界创建"], ["model", "模型连接"], ["prompts", "提示词管理"], ["language", "界面语言"], ["protection", "内容保护"]] as const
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
export type View = { world: string; area: Area; item: string; version?: number; selection?: SourceSelection }

export function directoryFor({ area, item }: View) {
  if (area === "wiki" && item !== "overview" && item !== "timeline" && item !== "graph")
    return "wiki"
  if (area === "space" && item !== "overview" && item !== "checks")
    return "space"
  return null
}

export function pathFor(world: string, area: Area, item = initialItems[area], version?: number, selection?: SourceSelection) {
  return `#${!world || world === sampleWorld.id ? "" : `world/${world}/`}${area}/${item}` +
    (version ? `/v${version}${selection ? `-${selection.start}-${selection.end}` : ""}` : "")
}

export function routeFor(hash: string, worlds: World[], demo = true): View {
  const segments = hash.slice(1).split("/")
  const [prefix, worldId = "", legacyEntry = ""] = segments
  if (!demo && prefix === "wiki" && worldIdentity.test(worldId)) {
    return { world: worldId, area: "wiki", item: worldIdentity.test(legacyEntry) ? legacyEntry : "index" }
  }
  const nested = prefix === "world"
  const world =
    nested && (demo ? worlds.some((entry) => entry.id === worldId) : worldIdentity.test(worldId))
      ? worldId
      : demo ? sampleWorld.id : ""
  const [section = "", item = "", versionPart = ""] = nested ? segments.slice(2) : segments
  if (!Object.hasOwn(areas, section))
    return { world, area: "home", item: "worlds" }
  const area = section as Area
  const items: Record<Area, readonly string[]> = {
    home: ["worlds", "drafts"],
    tasks: ["queue"],
    history: ["changes"],
    create: ["draft", "notes", "outline"],
    wiki: ["overview", "index", ...(demo ? articleIds : ["definitions", "graph"]), "timeline"],
    space: ["overview", "files", "checks", ...(demo ? sourceIds : [])],
    settings: demo ? ["collaboration"] : settingSections.map(([key]) => key),
  }
  const parsed = !demo && (area === "space" || area === "history" && item === "changes") ? /^v([1-9]\d*)(?:-(\d+)-(\d+))?$/.exec(versionPart) : null
  const version = Number(parsed?.[1])
  const start = Number(parsed?.[2]), end = Number(parsed?.[3])
  return {
    world,
    area,
    item: items[area].includes(item) || (!demo && (world || area === "tasks") && ["wiki", "space", "history", "tasks"].includes(area) && worldIdentity.test(item)) ? item : initialItems[area],
    version: Number.isSafeInteger(version) && version > 0 ? version : undefined,
    selection: Number.isSafeInteger(start) && Number.isSafeInteger(end) && end > start ? { start, end } : undefined,
  }
}

export function viewTitle(view: View) {
  if (view.item === "overview") return areas[view.area]
  if (view.item === "definitions") return "字段定义"
  if (view.item === "graph") return "关系图"
  if (view.area === "wiki")
    return view.item === "timeline"
      ? "时间线"
      : view.item === "index" || view.world !== sampleWorld.id
        ? "Wiki"
        : articles[view.item as ArticleId].name
  if (view.area === "space") {
    if (view.item === "checks") return "检查"
    return view.item === "files" || view.world !== sampleWorld.id
      ? "资料"
      : sources[view.item as SourceId].name
  }
  if (view.area === "history" && view.version) return `修订 ${view.version}`
  if (view.area === "home" && view.item === "drafts") return "草案"
  if (view.area === "create")
    return (
      ({ notes: "创建资料", outline: "世界设定" } as Record<string, string>)[
        view.item
      ] ?? "创建世界"
    )
  return areas[view.area]
}

export type Change = {
  article: ArticleId
  before: string
  after: string
  at: string
}

export function readSession<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? fallback
  } catch {
    return fallback
  }
}

export function writeSession<T>(key: string, value: T) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
