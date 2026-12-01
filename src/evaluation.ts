import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
export async function readData(path: string) { return JSON.parse(await readFile(new URL(`../${path}`, import.meta.url), 'utf8')); }
export function semanticDifferences(intent: unknown, expected: Record<string, unknown>) {
  return Object.entries(expected).filter(([path, value]) => {
    const actual = path.split('.').reduce((o: any, key) => o?.[key], intent);
    // Order is irrelevant only for sets of labels; string and scalar values remain exact.
    return !isDeepStrictEqual(Array.isArray(actual) ? [...actual].sort() : actual, Array.isArray(value) ? [...value].sort() : value);
  }).map(([field]) => field);
}
export const OFFLINE_COVERAGE = {
  C01: '意图结构校验；自然语言理解另由M01实测',
  C02: '允许未知媒体；未知输入理解另由M02/M10实测',
  C03: '空媒体不改写为game；编号理解另由M03实测',
  C04: '同名、续作、原声带与版本并列，模型未选中的候选也保留；整场景仍未执行',
  C05: 'only选源硬过滤；语言理解另由M04实测',
  C06: 'prefer排序允许其他源；R2运行器首查后至多一次补查，only范围不会跳出',
  C07: '字幕资源种类、排除网盘；语言理解另由M06实测',
  C08: '原句与轮次验证；继承语义另由M07/M11实测',
  C09: '金标准评估可识别残留限制；撤销另由M08/M12实测',
  C10: '季数候选判定', C11: '平台、语言差异候选判定',
  C12: '覆盖缺口保留媒体限制', C13: '非空结果仍须匹配',
  C14: '同引擎同查询去重；摘要原文支持的一次别名补查，不等于作品身份确认',
  C15: '证据级别保留；没有详情抓取运行器',
  C16: '去重保留版本与观察来源；独立来源须有originId',
  C17: 'SearXNG局部故障及超时传递', C18: '全部故障区别于未找到',
  C19: '正常空结果', C20: '仅一次结构修复、无隐式重试',
  C21: '引用只能解析已有ID',
  C24: '查询控制语法与返回引擎集合校验',
  C25: '全局模型/搜索/详情/时间预算', C27: '实际fetch与响应体读取取消',
  C28: '搜索摘要仅标候选；未提供评论提取',
};
export const DEFERRED = {
  C22: '摘要已进入受约束候选复查；恶意网页注入的端到端对照仍未执行',
  C23: '候选链接已有主机校验；无详情执行器，DNS/私网重定向防护未验收',
  C26: '只有本地API和单进程记账；公开身份与共享原子额度在R3实施',
};
