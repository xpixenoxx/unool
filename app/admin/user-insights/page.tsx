'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Users,
  TrendingUp,
  PieChart,
  BarChart3,
  Share2,
  RefreshCw,
  ArrowLeft,
  Layers,
  Activity,
  Zap,
  Clock,
  Hourglass,
  LayoutGrid,
  PenTool,
  CalendarDays,
  Radio,
  Lock,
  Gift,
  Globe,
  CreditCard,
  Settings as SettingsIcon,
  ListOrdered,
  Search,
  Instagram,
  Sparkles,
  FileText,
  Megaphone,
} from 'lucide-react';
import {
  Box,
  Flex,
  Text,
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  Badge,
  Button,
} from '@/components/ui';
import { InteractiveSignupChart } from '@/components/admin/interactive-signup-chart';

// ---- Types ----
interface PlanDetail { plan: string; count: number; percentage: number; }
interface RecentUserItem {
  id: string;
  email: string;
  plan: string;
  createdAt: string;
  isSuspended: boolean;
  totalTimeSeconds?: number;
  formattedTimeSpent?: string;
  topSection?: string;
}

interface UserBreakdown {
  total: number;
  newUsersLast30Days: number;
  byPlan: Record<string, number>;
  planDetails: PlanDetail[];
  registrationsLast30Days: Array<{ date: string; count: number }>;
  recentUsers?: RecentUserItem[];
}

interface PlatformStat { platform: string; users: number; }

interface SectionTimeStat {
  section: string;
  name: string;
  color: string;
  description: string;
  totalSeconds: number;
  formattedTotal: string;
  percentage: number;
  activeUsersCount: number;
  liveUsersCount?: number;
  avgSecondsPerUser: number;
  formattedAvg: string;
}

interface TimeSpentStats {
  overallSeconds: number;
  formattedOverall: string;
  avgSecondsPerUser: number;
  formattedAvgPerUser: string;
  trackedUsersCount: number;
  liveNowUsersCount?: number;
  mostActiveSection: string;
  sections: SectionTimeStat[];
}

interface AutomationInstagramAccount {
  platformUserId: string;
  username: string | null;
  displayName: string | null;
  status: string;
}

interface ActiveAutomationUserItem {
  userId: string;
  email: string;
  instagramAccounts: AutomationInstagramAccount[];
  commentsAutoEnabled: boolean;
  dmAutoEnabled: boolean;
  usingPostContext: boolean;
  activePostContextsCount: number;
  totalPostContextsCount: number;
  usingCampaigns: boolean;
  activeCampaignsCount: number;
  totalCampaignsCount: number;
  usingIcebreakers: boolean;
  icebreakersCount: number;
  lastUpdatedAt: string | null;
}

interface AutomationAdoptionStats {
  activeAutomationUsersCount: number;
  totalRegisteredUsers: number;
  usingPostContextCount: number;
  totalActivePostContexts: number;
  usingCampaignsCount: number;
  totalActiveCampaigns: number;
  usingIcebreakersCount: number;
  totalIcebreakersConfigured: number;
  activeUsers: ActiveAutomationUserItem[];
}

interface Insights {
  userBreakdown: UserBreakdown;
  postsByPlatform: Record<string, number>;
  platformStats: {
    usersByPlatformCount: Array<{ platformCount: number; users: number }>;
    usersWithNoPlatforms: number;
    oneChannelUsers: number;
    multiChannelUsers: number;
    platformUserCounts: PlatformStat[];
    exclusivePlatformUsers: PlatformStat[];
  };
  timeSpentStats?: TimeSpentStats;
  automationStats?: AutomationAdoptionStats;
  generatedAt: string;
}

// ---- Plan colors ----
const PLAN_COLORS: Record<string, string> = {
  free: '#10b981',
  spark: '#10b981',
  creator: '#3b82f6',
  pro: '#8b5cf6',
  studio: '#f59e0b',
  enterprise: '#ef4444',
};
const PLAN_LABELS: Record<string, string> = {
  free: 'Spark (Free)', spark: 'Spark (Free)', creator: 'Creator',
  pro: 'Pro', studio: 'Studio', enterprise: 'Enterprise',
};

// ---- Platform colors ----
const PLATFORM_COLORS: Record<string, string> = {
  linkedin: '#0a66c2',
  instagram: '#e1306c',
  x: '#000000',
  twitter: '#1da1f2',
  threads: '#000000',
  facebook: '#1877f2',
  bluesky: '#0085ff',
  youtube: '#ff0000',
  pinterest: '#bd081c',
  reddit: '#ff4500',
  mastodon: '#6364ff',
  slack: '#4a154b',
  telegram: '#229ed9',
  discord: '#5865f2',
  medium: '#00ab6c',
  kick: '#53fc18',
  dribbble: '#ea4c89',
  whop: '#ff6243',
  manual: '#6b7280',
};

function getPlatformColor(p: string) {
  return PLATFORM_COLORS[p.toLowerCase()] || '#6b7280';
}

function getSectionIcon(section: string) {
  const iconProps = { className: 'h-4 w-4 shrink-0' };
  switch (section) {
    case 'overview': return <LayoutGrid {...iconProps} />;
    case 'studio': return <PenTool {...iconProps} />;
    case 'flightplan': return <CalendarDays {...iconProps} />;
    case 'signal': return <Radio {...iconProps} />;
    case 'automation': return <Zap {...iconProps} />;
    case 'unlock-gates': return <Lock {...iconProps} />;
    case 'referrals': return <Gift {...iconProps} />;
    case 'profile': return <Globe {...iconProps} />;
    case 'billing': return <CreditCard {...iconProps} />;
    case 'settings': return <SettingsIcon {...iconProps} />;
    default: return <Clock {...iconProps} />;
  }
}

// ---- SVG Donut Chart ----
function DonutChart({ data, total, cx = 80, cy = 80, r = 60, stroke = 14 }: {
  data: Array<{ label: string; value: number; color: string }>;
  total: number;
  cx?: number; cy?: number; r?: number; stroke?: number;
}) {
  const [hovered, setHovered] = React.useState<number | null>(null);
  if (total === 0) return (
    <svg width={cx * 2} height={cy * 2} viewBox={`0 0 ${cx * 2} ${cy * 2}`}>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} className="text-muted/30" />
      <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" className="fill-muted-foreground" fontSize="11">No data</text>
    </svg>
  );
  let offset = -90;
  const segments = data.filter(d => d.value > 0).map((d) => {
    const pct = d.value / total;
    const degrees = pct * 360;
    const startAngle = offset;
    offset += degrees;
    return { ...d, pct, degrees, startAngle };
  });
  function polarToCartesian(cx: number, cy: number, r: number, deg: number) {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }
  function arcPath(cx: number, cy: number, r: number, start: number, end: number) {
    const s = polarToCartesian(cx, cy, r, start);
    const e = polarToCartesian(cx, cy, r, end);
    const large = end - start > 180 ? 1 : 0;
    return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 1 ${e.x} ${e.y}`;
  }
  const hov = hovered !== null ? segments[hovered] : null;
  return (
    <svg width={cx * 2} height={cy * 2} viewBox={`0 0 ${cx * 2} ${cy * 2}`}>
      {segments.map((s, i) => (
        <path
          key={i}
          d={arcPath(cx, cy, r, s.startAngle, s.startAngle + s.degrees - 0.5)}
          fill="none"
          stroke={s.color}
          strokeWidth={hovered === i ? stroke + 4 : stroke}
          strokeLinecap="round"
          style={{ cursor: 'pointer', transition: 'stroke-width 0.15s' }}
          onMouseEnter={() => setHovered(i)}
          onMouseLeave={() => setHovered(null)}
        />
      ))}
      {hov ? (
        <>
          <text x={cx} y={cy - 8} textAnchor="middle" dominantBaseline="middle" fill={hov.color} fontSize="18" fontWeight="bold">{hov.value}</text>
          <text x={cx} y={cy + 10} textAnchor="middle" dominantBaseline="middle" fill="#888" fontSize="10">{hov.label}</text>
          <text x={cx} y={cy + 22} textAnchor="middle" dominantBaseline="middle" fill="#aaa" fontSize="10">{(hov.pct * 100).toFixed(1)}%</text>
        </>
      ) : (
        <>
          <text x={cx} y={cy - 4} textAnchor="middle" dominantBaseline="middle" fontSize="22" fontWeight="bold" className="fill-foreground" fill="currentColor">{total}</text>
          <text x={cx} y={cy + 12} textAnchor="middle" dominantBaseline="middle" fontSize="10" fill="#888">total</text>
        </>
      )}
    </svg>
  );
}

// ---- SVG Bar Chart ----
function BarChart({ data, color = '#8b5cf6', maxItems = 12 }: {
  data: Array<{ label: string; value: number }>;
  color?: string;
  maxItems?: number;
}) {
  const [hov, setHov] = React.useState<number | null>(null);
  const items = data.slice(0, maxItems);
  const maxVal = Math.max(...items.map(d => d.value), 1);

  const totalW = 560;
  const chartH = 110;
  const topPad = 22;
  const bottomPad = 56;
  const leftPad = 28;
  const rightPad = 16;
  const svgH = chartH + topPad + bottomPad;

  const usableW = totalW - leftPad - rightPad;
  const slotW = usableW / Math.max(items.length, 1);
  const barW = Math.min(28, Math.max(16, slotW - 8));

  return (
    <div className="w-full">
      <svg
        viewBox={`0 0 ${totalW} ${svgH}`}
        className="w-full h-auto overflow-visible select-none"
        style={{ display: 'block' }}
      >
        {/* Baseline */}
        <line
          x1={leftPad}
          y1={topPad + chartH}
          x2={totalW - rightPad}
          y2={topPad + chartH}
          stroke="currentColor"
          className="text-border/80"
        />

        {items.map((d, i) => {
          const h = Math.max((d.value / maxVal) * chartH, d.value > 0 ? 4 : 2);
          const x = leftPad + i * slotW + (slotW - barW) / 2;
          const y = topPad + chartH - h;
          const isHov = hov === i;

          return (
            <g
              key={i}
              onMouseEnter={() => setHov(i)}
              onMouseLeave={() => setHov(null)}
              style={{ cursor: 'pointer' }}
            >
              <rect
                x={leftPad + i * slotW}
                y={topPad}
                width={slotW}
                height={chartH + bottomPad}
                fill="transparent"
              />
              <rect
                x={x}
                y={y}
                width={barW}
                height={h}
                rx={4}
                fill={color}
                opacity={isHov ? 1 : d.value > 0 ? 0.8 : 0.25}
                style={{
                  filter: isHov ? `drop-shadow(0 3px 6px ${color}50)` : undefined,
                  transition: 'all 0.15s ease',
                }}
              />
              {isHov && (
                <text
                  x={x + barW / 2}
                  y={y - 5}
                  textAnchor="middle"
                  fontSize="10"
                  fill={color}
                  fontWeight="bold"
                >
                  {d.value}m
                </text>
              )}
              <text
                x={x + barW / 2}
                y={topPad + chartH + 16}
                textAnchor="end"
                transform={`rotate(-36, ${x + barW / 2}, ${topPad + chartH + 16})`}
                fontSize="9.5"
                fontWeight={isHov ? 'bold' : 'normal'}
                fill={isHov ? color : 'currentColor'}
                className={!isHov ? 'fill-muted-foreground' : ''}
                style={{ transition: 'fill 0.15s ease' }}
              >
                {d.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---- Section Active Users Bar Chart (Real-time live user adoption per section) ----
function SectionUsersBarChart({
  sections,
  totalUsers,
}: {
  sections: SectionTimeStat[];
  totalUsers: number;
}) {
  const [hoveredIndex, setHoveredIndex] = React.useState<number | null>(null);
  const [viewMode, setViewMode] = React.useState<'chart' | 'ranked'>('chart');

  // Sort sections descending by activeUsersCount, then by totalSeconds
  const sortedSections = React.useMemo(() => {
    return [...sections].sort((a, b) => {
      if (b.activeUsersCount !== a.activeUsersCount) {
        return b.activeUsersCount - a.activeUsersCount;
      }
      return b.totalSeconds - a.totalSeconds;
    });
  }, [sections]);

  const maxVal = React.useMemo(() => {
    return Math.max(...sortedSections.map((s) => s.activeUsersCount), 1);
  }, [sortedSections]);

  // Dynamic integer Y-axis scale (clean integer gridlines, never duplicates)
  const { maxScale, yTicks } = React.useMemo(() => {
    if (maxVal <= 2) return { maxScale: 2, yTicks: [2, 1, 0] };
    if (maxVal <= 4) return { maxScale: 4, yTicks: [4, 3, 2, 1, 0] };
    if (maxVal <= 6) return { maxScale: 6, yTicks: [6, 4, 2, 0] };
    if (maxVal <= 10) return { maxScale: 10, yTicks: [10, 8, 6, 4, 2, 0] };
    const step = Math.ceil(maxVal / 4);
    const top = step * 4;
    return { maxScale: top, yTicks: [top, step * 3, step * 2, step, 0] };
  }, [maxVal]);

  // Responsive viewBox coordinates
  const totalW = 560;
  const chartH = 150;
  const leftPad = 36;
  const rightPad = 16;
  const topPad = 32;
  const bottomPad = 72; // Ample room for full angled labels & indicator dots
  const svgH = chartH + topPad + bottomPad;

  const usableW = totalW - leftPad - rightPad;
  const slotW = usableW / Math.max(sortedSections.length, 1);
  const barW = Math.min(34, Math.max(22, slotW - 14));

  const hoveredItem = hoveredIndex !== null ? sortedSections[hoveredIndex] : null;
  const hoveredPct = hoveredItem && totalUsers > 0
    ? ((hoveredItem.activeUsersCount / totalUsers) * 100).toFixed(1)
    : null;

  return (
    <div className="p-4 rounded-xl border border-border/60 bg-muted/20 space-y-3.5">
      {/* Header with Title, Real-Time status, and View Toggle */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-emerald-500" />
            <Text size="sm" weight="semibold" color="foreground">Active Users by Section</Text>
          </div>
          <Text size="xs" color="muted">Unique users actively using each dashboard section</Text>
        </div>
        <div className="flex items-center gap-2">
          {/* View Toggle */}
          <div className="inline-flex items-center rounded-lg border border-border/60 bg-background/80 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('chart')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md transition-all font-medium ${
                viewMode === 'chart'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-semibold shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              Chart
            </button>
            <button
              type="button"
              onClick={() => setViewMode('ranked')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md transition-all font-medium ${
                viewMode === 'ranked'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-semibold shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <ListOrdered className="h-3.5 w-3.5" />
              Ranked
            </button>
          </div>

          <Badge variant="outline" className="text-[10px] bg-emerald-500/10 text-emerald-600 border-emerald-500/30 font-medium gap-1 py-0.5 px-2">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
            Live
          </Badge>
        </div>
      </div>

      {/* Interactive Tooltip status row */}
      <div className="min-h-[26px] flex items-center justify-between text-xs px-2 py-1 rounded-lg bg-background/60 border border-border/40">
        {hoveredItem ? (
          <div className="flex items-center gap-2 animate-in fade-in duration-100 flex-wrap min-w-0">
            <span className="h-2 w-2 rounded-full shrink-0" style={{ background: hoveredItem.color }} />
            <span className="font-semibold text-foreground truncate">{hoveredItem.name}:</span>
            <span className="font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
              {hoveredItem.activeUsersCount} {hoveredItem.activeUsersCount === 1 ? 'user' : 'users'}
            </span>
            {hoveredPct && (
              <span className="text-muted-foreground font-mono text-[11px] shrink-0">
                ({hoveredPct}% reach of {totalUsers})
              </span>
            )}
            <span className="text-muted-foreground text-[11px] shrink-0">· Total {hoveredItem.formattedTotal} (Avg {hoveredItem.formattedAvg})</span>
            {hoveredItem.liveUsersCount && hoveredItem.liveUsersCount > 0 ? (
              <Badge variant="outline" className="text-[9px] bg-emerald-500/10 text-emerald-600 border-emerald-500/30 font-medium py-0 px-1.5 ml-1">
                {hoveredItem.liveUsersCount} live now
              </Badge>
            ) : null}
          </div>
        ) : (
          <span className="text-muted-foreground text-[11px] italic">
            Hover over any section to view user counts, reach & average session time
          </span>
        )}
        <span className="text-muted-foreground font-mono text-[11px] shrink-0 ml-2">
          Base: <strong className="text-foreground">{totalUsers}</strong> {totalUsers === 1 ? 'user' : 'users'} tracked
        </span>
      </div>

      {viewMode === 'chart' ? (
        /* SVG Bar Chart with Responsive ViewBox & Angled Full Labels */
        <div className="w-full">
          <svg
            viewBox={`0 0 ${totalW} ${svgH}`}
            className="w-full h-auto overflow-visible select-none"
            style={{ display: 'block' }}
          >
            <defs>
              {sortedSections.map((sec) => (
                <linearGradient key={`grad-${sec.section}`} id={`bar-grad-${sec.section}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={sec.color} stopOpacity="1" />
                  <stop offset="100%" stopColor={sec.color} stopOpacity="0.75" />
                </linearGradient>
              ))}
            </defs>

            {/* Y-axis grid lines */}
            {yTicks.map((tick) => {
              const y = topPad + chartH * (1 - tick / maxScale);
              return (
                <g key={tick}>
                  <line
                    x1={leftPad}
                    y1={y}
                    x2={totalW - rightPad}
                    y2={y}
                    stroke="currentColor"
                    strokeDasharray={tick === 0 ? undefined : '3 3'}
                    className={tick === 0 ? 'text-border/80' : 'text-border/25'}
                  />
                  <text
                    x={leftPad - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    className="fill-muted-foreground font-mono"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {/* Section Bars */}
            {sortedSections.map((sec, i) => {
              const x = leftPad + i * slotW + (slotW - barW) / 2;
              const isHovered = hoveredIndex === i;
              const hasUsers = sec.activeUsersCount > 0;
              const barHeight = hasUsers
                ? Math.max((sec.activeUsersCount / maxScale) * chartH, 8)
                : 3;
              const y = topPad + chartH - barHeight;

              return (
                <g
                  key={sec.section}
                  onMouseEnter={() => setHoveredIndex(i)}
                  onMouseLeave={() => setHoveredIndex(null)}
                  style={{ cursor: 'pointer' }}
                  className="transition-all duration-150"
                >
                  {/* Invisible hit area for effortless hover */}
                  <rect
                    x={leftPad + i * slotW}
                    y={topPad - 10}
                    width={slotW}
                    height={chartH + bottomPad + 10}
                    fill="transparent"
                  />

                  {/* Hover background column indicator */}
                  {isHovered && (
                    <rect
                      x={leftPad + i * slotW + 2}
                      y={topPad}
                      width={slotW - 4}
                      height={chartH}
                      rx={6}
                      fill="currentColor"
                      className="fill-muted/40"
                    />
                  )}

                  {/* The Bar */}
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barHeight}
                    rx={5}
                    fill={`url(#bar-grad-${sec.section})`}
                    opacity={isHovered ? 1 : hasUsers ? 0.9 : 0.25}
                    style={{
                      filter: isHovered ? `drop-shadow(0 4px 10px ${sec.color}60)` : undefined,
                      transition: 'all 0.2s ease',
                    }}
                  />

                  {/* Value on top of bar */}
                  <text
                    x={x + barW / 2}
                    y={y - 6}
                    textAnchor="middle"
                    fontSize={isHovered ? '11.5' : '10.5'}
                    fontWeight={isHovered ? 'bold' : 'semibold'}
                    fill={hasUsers ? (isHovered ? sec.color : 'currentColor') : 'var(--muted-foreground)'}
                    className={hasUsers && !isHovered ? 'fill-foreground' : ''}
                  >
                    {sec.activeUsersCount}
                  </text>

                  {/* Section colored indicator dot */}
                  <circle
                    cx={x + barW / 2}
                    cy={topPad + chartH + 12}
                    r={isHovered ? 4.5 : 3}
                    fill={sec.color}
                    style={{ transition: 'r 0.15s ease' }}
                  />

                  {/* Section Full Name (Angled so NO truncation occurs) */}
                  <text
                    x={x + barW / 2}
                    y={topPad + chartH + 26}
                    textAnchor="end"
                    transform={`rotate(-36, ${x + barW / 2}, ${topPad + chartH + 26})`}
                    fontSize="10"
                    fontWeight={isHovered ? '700' : '500'}
                    fill={isHovered ? sec.color : 'currentColor'}
                    className={!isHovered ? 'fill-muted-foreground' : ''}
                    style={{ transition: 'fill 0.15s ease, font-weight 0.15s ease' }}
                  >
                    {sec.name}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      ) : (
        /* Ranked Table / Horizontal Adoption Rows */
        <div className="space-y-2 pt-1">
          {sortedSections.map((sec, rank) => {
            const pct = totalUsers > 0 ? ((sec.activeUsersCount / totalUsers) * 100).toFixed(0) : '0';
            const isHovered = hoveredIndex === rank;

            return (
              <div
                key={sec.section}
                onMouseEnter={() => setHoveredIndex(rank)}
                onMouseLeave={() => setHoveredIndex(null)}
                className={`p-2.5 rounded-lg border transition-all flex items-center justify-between gap-3 text-xs ${
                  isHovered
                    ? 'border-border bg-muted/40 shadow-sm'
                    : 'border-border/40 bg-background/50 hover:bg-muted/20'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="font-mono text-[11px] text-muted-foreground w-4 text-center shrink-0">
                    #{rank + 1}
                  </span>
                  <div
                    className="p-1 rounded-md text-white shrink-0 flex items-center justify-center"
                    style={{ background: sec.color }}
                  >
                    {getSectionIcon(sec.section)}
                  </div>
                  <div className="min-w-0">
                    <span className="font-semibold text-foreground block truncate">
                      {sec.name}
                    </span>
                    <span className="text-[10px] text-muted-foreground block truncate">
                      {sec.description}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  {/* Mini progress bar */}
                  <div className="w-24 h-2 bg-muted rounded-full overflow-hidden hidden sm:block">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${Math.max(Number(pct), sec.activeUsersCount > 0 ? 5 : 0)}%`,
                        background: sec.color,
                      }}
                    />
                  </div>

                  <div className="text-right">
                    <span className="font-bold text-foreground">
                      {sec.activeUsersCount} <span className="text-muted-foreground font-normal text-[11px]">/ {totalUsers}</span>
                    </span>
                    <span className="text-[10px] text-muted-foreground ml-1.5 font-mono">
                      ({pct}%)
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Clarifying footer note */}
      <Text size="xs" color="muted" className="text-center text-[11px]">
        Values show distinct active users tracked across sections from real browser activity
      </Text>
    </div>
  );
}

// ---- Platform Posts Bar Chart (Expanded & Interactive with Percentages and Hover Counts) ----
function PlatformPostsBarChart({ data }: { data: Array<{ label: string; value: number }> }) {
  const [hoveredIndex, setHoveredIndex] = React.useState<number | null>(null);

  const total = React.useMemo(() => data.reduce((acc, d) => acc + d.value, 0), [data]);
  const maxVal = React.useMemo(() => Math.max(...data.map(d => d.value), 1), [data]);

  const chartH = 260; // Expanded, prominent height
  const barW = 46;    // Spacious bar width
  const gap = 16;     // Clean spacing
  const leftPad = 48; // Room for Y-axis scale
  const topPad = 48;  // Room for percentage & hover badge
  const bottomPad = 52; // Room for platform brand dot & label

  const totalW = leftPad + data.length * (barW + gap) + 16;
  const svgH = chartH + topPad + bottomPad;

  // 5 Y-axis grid divisions (100%, 75%, 50%, 25%, 0%)
  const yTicks = [1, 0.75, 0.5, 0.25, 0];

  const hoveredItem = hoveredIndex !== null ? data[hoveredIndex] : null;
  const hoveredPct = hoveredItem && total > 0 ? ((hoveredItem.value / total) * 100).toFixed(1) : null;

  return (
    <div className="space-y-3">
      {/* Interactive status / hint header */}
      <div className="flex items-center justify-between px-1 py-1.5 text-xs border-b border-border/40">
        <div className="flex items-center gap-2 min-h-[24px]">
          {hoveredItem ? (
            <div className="flex items-center gap-2 animate-in fade-in duration-150">
              <span
                className="h-2.5 w-2.5 rounded-full inline-block shrink-0"
                style={{ background: getPlatformColor(hoveredItem.label) }}
              />
              <span className="font-bold text-foreground capitalize text-sm">{hoveredItem.label}:</span>
              <span className="font-bold text-sm text-blue-600 dark:text-blue-400">
                {hoveredItem.value.toLocaleString()} posts
              </span>
              <span className="text-muted-foreground font-mono">({hoveredPct}% of total)</span>
            </div>
          ) : (
            <span className="text-muted-foreground italic flex items-center gap-1.5">
              <span>💡</span> Hover over any percentage or bar to view the exact post count
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-muted-foreground font-mono text-[11px]">
          <span>Total: <strong className="text-foreground">{total.toLocaleString()}</strong></span>
          <span>Platforms: <strong className="text-foreground">{data.length}</strong></span>
        </div>
      </div>

      {/* SVG Canvas */}
      <div className="overflow-x-auto pb-2">
        <svg
          width={Math.max(totalW, 640)}
          height={svgH}
          style={{ display: 'block' }}
          className="w-full min-w-[640px]"
        >
          {/* Y-axis gridlines & labels */}
          {yTicks.map((tick) => {
            const y = topPad + chartH * (1 - tick);
            const tickVal = Math.round(maxVal * tick);
            return (
              <g key={tick}>
                <line
                  x1={leftPad}
                  y1={y}
                  x2={totalW - 16}
                  y2={y}
                  stroke="currentColor"
                  strokeDasharray={tick === 0 ? undefined : '3 3'}
                  strokeWidth={tick === 0 ? 1.5 : 1}
                  className={tick === 0 ? 'stroke-border' : 'stroke-border/40'}
                />
                <text
                  x={leftPad - 10}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  className="fill-muted-foreground font-mono select-none"
                >
                  {tickVal}
                </text>
              </g>
            );
          })}

          {/* Platform bars */}
          {data.map((d, i) => {
            const isHov = hoveredIndex === i;
            const pct = total > 0 ? ((d.value / total) * 100).toFixed(1) : '0';
            const barHeight = Math.max((d.value / maxVal) * chartH, 4);
            const x = leftPad + i * (barW + gap);
            const y = topPad + (chartH - barHeight);
            const brandColor = getPlatformColor(d.label);
            const centerX = x + barW / 2;

            return (
              <g
                key={d.label}
                onMouseEnter={() => setHoveredIndex(i)}
                onMouseLeave={() => setHoveredIndex(null)}
                style={{ cursor: 'pointer' }}
              >
                {/* Background hover highlight column */}
                <rect
                  x={x - 4}
                  y={topPad}
                  width={barW + 8}
                  height={chartH + 42}
                  fill="currentColor"
                  className={isHov ? 'fill-muted/30' : 'fill-transparent'}
                  rx={6}
                />

                {/* Vertical platform bar */}
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={barHeight}
                  rx={6}
                  fill={brandColor}
                  opacity={isHov ? 1 : 0.88}
                  style={{
                    filter: isHov ? 'brightness(1.1) drop-shadow(0 4px 8px rgba(0,0,0,0.2))' : undefined,
                    transition: 'all 0.15s ease',
                  }}
                />

                {/* Percentage / Count label above the bar */}
                {/* Default: Percentage. On hover (over bar or percentage): Actual number */}
                {isHov ? (
                  <g>
                    <rect
                      x={centerX - 24}
                      y={y - 25}
                      width={48}
                      height={20}
                      rx={5}
                      fill={brandColor}
                      className="shadow-sm"
                    />
                    <text
                      x={centerX}
                      y={y - 11}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="bold"
                      fill="#ffffff"
                      className="font-mono select-none pointer-events-none"
                    >
                      {d.value.toLocaleString()}
                    </text>
                  </g>
                ) : (
                  <text
                    x={centerX}
                    y={y - 8}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="600"
                    className="fill-foreground font-mono select-none"
                  >
                    {pct}%
                  </text>
                )}

                {/* Platform indicator dot */}
                <circle
                  cx={centerX}
                  cy={topPad + chartH + 16}
                  r={3.5}
                  fill={brandColor}
                />

                {/* Platform Label below */}
                <text
                  x={centerX}
                  y={topPad + chartH + 34}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight={isHov ? 'bold' : '500'}
                  className={isHov ? 'fill-foreground capitalize select-none' : 'fill-muted-foreground capitalize select-none'}
                >
                  {d.label.length > 9 ? d.label.slice(0, 8) + '…' : d.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

// ---- Metric Pill ----
function MetricPill({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="flex items-center justify-between p-3 rounded-xl bg-muted/40 border border-border/50">
      <div className="flex items-center gap-2">
        <div className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
        <span className="text-sm font-medium text-foreground">{label}</span>
      </div>
      <span className="text-sm font-bold" style={{ color }}>{value.toLocaleString()}</span>
    </div>
  );
}

// ---- Progress row ----
function PlanRow({ plan, count, percentage, color, label }: { plan: string; count: number; percentage: number; color: string; label: string }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="h-2 w-2 rounded-full" style={{ background: color }} />
          <span className="text-sm font-medium">{label}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm font-bold">{count}</span>
          <span className="text-xs text-muted-foreground w-10 text-right">{percentage}%</span>
        </div>
      </div>
      <div className="h-1.5 bg-muted rounded-full overflow-hidden">
        <div
          className="h-full rounded-full transition-all duration-700"
          style={{ width: `${percentage}%`, background: color }}
        />
      </div>
    </div>
  );
}

// ---- Main Page ----
let cached: { data: Insights; ts: number } | null = null;

function UserInsightsDashboard({
  data,
  lastSync,
  onRefresh,
}: {
  data: Insights;
  lastSync: string;
  onRefresh: () => void;
}) {
  const { userBreakdown, postsByPlatform, platformStats, timeSpentStats, automationStats } = data;

  const [automationFilter, setAutomationFilter] = React.useState<'all' | 'post_context' | 'campaigns' | 'icebreakers'>('all');
  const [automationSearch, setAutomationSearch] = React.useState('');

  const filteredAutomationUsers = React.useMemo(() => {
    const list = automationStats?.activeUsers || [];
    const q = automationSearch.trim().toLowerCase();
    return list.filter((u) => {
      if (automationFilter === 'post_context' && !u.usingPostContext) return false;
      if (automationFilter === 'campaigns' && !u.usingCampaigns) return false;
      if (automationFilter === 'icebreakers' && !u.usingIcebreakers) return false;
      if (!q) return true;
      if (u.email.toLowerCase().includes(q)) return true;
      return u.instagramAccounts.some(
        (ig) =>
          ig.platformUserId.toLowerCase().includes(q) ||
          (ig.username && ig.username.toLowerCase().includes(q)) ||
          (ig.displayName && ig.displayName.toLowerCase().includes(q))
      );
    });
  }, [automationStats?.activeUsers, automationFilter, automationSearch]);

  // Consolidate 'free' and 'spark' into 'spark' (Spark (Free))
  const mergedPlanDetails = React.useMemo(() => {
    const map = new Map<string, { plan: string; count: number; percentage: number }>();
    (userBreakdown.planDetails || []).forEach((d) => {
      const canonicalKey = (d.plan === 'free' || d.plan === 'spark') ? 'spark' : d.plan;
      const existing = map.get(canonicalKey);
      if (existing) {
        existing.count += d.count;
      } else {
        map.set(canonicalKey, { plan: canonicalKey, count: d.count, percentage: d.percentage });
      }
    });
    const totalUsers = userBreakdown.total || 1;
    return Array.from(map.values())
      .map((item) => ({
        ...item,
        percentage: Math.round((item.count / totalUsers) * 1000) / 10,
      }))
      .sort((a, b) => b.count - a.count);
  }, [userBreakdown.planDetails, userBreakdown.total]);

  // Plan donut data
  const planDonutData = mergedPlanDetails.map(d => ({
    label: PLAN_LABELS[d.plan] || d.plan,
    value: d.count,
    color: PLAN_COLORS[d.plan] || '#6b7280',
  }));

  // Posts by platform bar data
  const postsBarData = Object.entries(postsByPlatform)
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);

  // Channel count donut
  const channelDonutData = [
    { label: 'No channel', value: platformStats.usersWithNoPlatforms, color: '#6b7280' },
    { label: '1 channel', value: platformStats.oneChannelUsers, color: '#10b981' },
    { label: '2+ channels', value: platformStats.multiChannelUsers, color: '#8b5cf6' },
  ].filter(d => d.value > 0);

  // Growth data (30d registrations)
  const regData = userBreakdown.registrationsLast30Days || [];

  // Sections time spent list
  const sectionsList = timeSpentStats?.sections || [];

  return (
    <Box className="space-y-6 pb-10">
      {/* Header */}
      <Flex between className="items-start gap-4 flex-wrap">
        <Flex column gap={2}>
          <Flex align="center" gap={3}>
            <Button variant="ghost" size="icon" asChild>
              <Link href="/admin"><ArrowLeft className="h-4 w-4" /></Link>
            </Button>
            <div>
              <Text size="3xl" weight="bold" color="foreground">User Insights</Text>
              <Text size="sm" color="muted">Real-time breakdown of user engagement, section time, plans, and platform reach.</Text>
            </div>
          </Flex>
        </Flex>
        <Flex gap={2} align="center">
          <Badge variant="outline" className="gap-1.5 py-1 px-2.5 text-xs font-normal">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            Live · auto-refresh 10s
          </Badge>
          {lastSync && <span className="text-[11px] text-muted-foreground">Last sync: {lastSync}</span>}
          <Button variant="outline" size="sm" onClick={onRefresh} className="h-8 gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
        </Flex>
      </Flex>

      {/* Top KPI row - Includes Overall Time & Most Active Section */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {[
          { label: 'Total Users', value: userBreakdown.total.toLocaleString(), icon: <Users className="h-5 w-5" />, color: '#8b5cf6', sub: 'All-time registered' },
          { label: 'New (30d)', value: userBreakdown.newUsersLast30Days.toLocaleString(), icon: <TrendingUp className="h-5 w-5" />, color: '#10b981', sub: `+${((userBreakdown.newUsersLast30Days / Math.max(userBreakdown.total, 1)) * 100).toFixed(1)}% of total` },
          {
            label: 'Overall Time in Unool',
            value: timeSpentStats?.formattedOverall || '0s',
            icon: <Clock className="h-5 w-5" />,
            color: '#6366f1',
            sub: timeSpentStats?.liveNowUsersCount && timeSpentStats.liveNowUsersCount > 0
              ? `🟢 ${timeSpentStats.liveNowUsersCount} active now · Avg ${timeSpentStats?.formattedAvgPerUser || '0s'}`
              : `Avg ${timeSpentStats?.formattedAvgPerUser || '0s'} / user`,
          },
          {
            label: 'Top Active Section',
            value: timeSpentStats?.mostActiveSection || 'Overview',
            icon: <Hourglass className="h-5 w-5" />,
            color: '#ec4899',
            sub: `${timeSpentStats?.trackedUsersCount || 0} active users tracked`,
          },
          { label: 'Posts Published', value: Object.values(postsByPlatform).reduce((a, b) => a + b, 0).toLocaleString(), icon: <Activity className="h-5 w-5" />, color: '#3b82f6', sub: 'Across platforms' },
          { label: 'Multi-Channel Users', value: platformStats.multiChannelUsers.toLocaleString(), icon: <Share2 className="h-5 w-5" />, color: '#f59e0b', sub: `${platformStats.oneChannelUsers} single-channel` },
        ].map((m) => (
          <Card key={m.label} variant="default" padding="lg" className="border-border/60">
            <CardContent className="p-0">
              <Flex between className="items-start">
                <div className="min-w-0 pr-1">
                  <Text size="sm" color="muted" weight="medium" className="truncate">{m.label}</Text>
                  <Text size="2xl" weight="bold" style={{ color: m.color }} className="truncate">{m.value}</Text>
                  <Text size="xs" color="muted" className="mt-1 truncate">{m.sub}</Text>
                </div>
                <div className="p-2 rounded-xl shrink-0" style={{ background: `${m.color}20` }}>
                  <div style={{ color: m.color }}>{m.icon}</div>
                </div>
              </Flex>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Row 2: Section Time Spent Breakdown (Requested Core Feature) */}
      <Card variant="analytics" padding="lg" className="border-border/60">
        <CardHeader className="pb-3">
          <Flex between className="items-center flex-wrap gap-2">
            <div>
              <Flex align="center" gap={2}>
                <Clock className="h-5 w-5 text-indigo-500" />
                <CardTitle className="text-xl">Time Spent by Dashboard Section</CardTitle>
              </Flex>
              <CardDescription>
                Detailed active time users spend across every section in Unool dashboard (Overview, Flight Plan, Studio, Referrals, Signal, etc.)
              </CardDescription>
            </div>
            <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
              <Badge variant="outline" className="text-xs bg-emerald-500/10 text-emerald-600 border-emerald-500/30 font-medium gap-1.5 py-1 px-2.5">
                <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                {timeSpentStats?.liveNowUsersCount && timeSpentStats.liveNowUsersCount > 0
                  ? `${timeSpentStats.liveNowUsersCount} active right now`
                  : 'Live Sync (10s)'}
              </Badge>
              <Badge variant="outline" className="text-xs bg-indigo-500/10 text-indigo-600 border-indigo-500/30 font-medium">
                Overall: {timeSpentStats?.formattedOverall || '0s'}
              </Badge>
              <Badge variant="outline" className="text-xs text-muted-foreground font-normal">
                {timeSpentStats?.trackedUsersCount || 0} active users tracked
              </Badge>
            </div>
          </Flex>
        </CardHeader>
        <CardContent className="space-y-6">
          {sectionsList.length > 0 ? (
            <div className="grid gap-6 lg:grid-cols-2">
              {/* Left Column: Progress bars for all sections */}
              <div className="space-y-4">
                <Text size="sm" weight="semibold" color="foreground">Section Engagement Breakdown</Text>
                <div className="space-y-3">
                  {sectionsList.map((sec) => (
                    <div key={sec.section} className="p-3 rounded-xl border border-border/50 bg-muted/20 hover:bg-muted/40 transition-colors space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className="p-1.5 rounded-lg text-white shrink-0 flex items-center justify-center"
                            style={{ background: sec.color }}
                          >
                            {getSectionIcon(sec.section)}
                          </div>
                          <div className="min-w-0">
                            <span className="text-sm font-bold text-foreground block truncate">{sec.name}</span>
                            <span className="text-xs text-muted-foreground block truncate">{sec.description}</span>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="text-sm font-bold" style={{ color: sec.color }}>
                            {sec.formattedTotal}
                          </span>
                          <span className="text-xs text-muted-foreground ml-2 font-mono">
                            {sec.percentage}%
                          </span>
                        </div>
                      </div>

                      {/* Percentage progress bar */}
                      <div className="h-2 bg-muted rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-700"
                          style={{
                            width: `${Math.max(sec.percentage, sec.totalSeconds > 0 ? 1 : 0)}%`,
                            background: sec.color,
                          }}
                        />
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-0.5">
                        <span>{sec.activeUsersCount} {sec.activeUsersCount === 1 ? 'user' : 'users'} engaged</span>
                        <span>Avg: {sec.formattedAvg} / user</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Right Column: Visual distribution summary + Quick stats */}
              <div className="space-y-4 flex flex-col justify-between">
                <div>
                  <Text size="sm" weight="semibold" color="foreground">Relative Time Distribution</Text>
                  <Text size="xs" color="muted" className="mb-3">Visual comparison of time invested per dashboard area</Text>
                  <BarChart
                    data={sectionsList.map(s => ({ label: s.name, value: Math.round(s.totalSeconds / 60) }))}
                    color="#6366f1"
                    maxItems={11}
                  />
                  <Text size="xs" color="muted" className="text-center mt-1">Values in active minutes</Text>
                </div>

                {/* Users by Dashboard Section Graph (Real-time live user adoption) */}
                <SectionUsersBarChart
                  sections={sectionsList}
                  totalUsers={timeSpentStats?.trackedUsersCount || userBreakdown.total || 1}
                />

                {/* Overall insights summary card */}
                <div className="p-4 rounded-xl border border-border/60 bg-muted/30 space-y-3">
                  <Text size="sm" weight="bold" color="foreground">Engagement Insights</Text>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="p-2.5 rounded-lg bg-background border border-border/40">
                      <span className="text-muted-foreground block">Overall Time Spent</span>
                      <span className="text-base font-bold text-indigo-600 dark:text-indigo-400">
                        {timeSpentStats?.formattedOverall || '0s'}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-background border border-border/40">
                      <span className="text-muted-foreground block">Avg Time per User</span>
                      <span className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                        {timeSpentStats?.formattedAvgPerUser || '0s'}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-background border border-border/40">
                      <span className="text-muted-foreground block">Top Active Area</span>
                      <span className="text-base font-bold text-amber-600 dark:text-amber-400">
                        {timeSpentStats?.mostActiveSection || 'Overview'}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-background border border-border/40">
                      <span className="text-muted-foreground block">Tracked Users</span>
                      <div className="flex items-baseline justify-between">
                        <span className="text-base font-bold text-purple-600 dark:text-purple-400">
                          {timeSpentStats?.trackedUsersCount || 0}
                        </span>
                        {timeSpentStats?.liveNowUsersCount && timeSpentStats.liveNowUsersCount > 0 ? (
                          <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            {timeSpentStats.liveNowUsersCount} live
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <Flex column align="center" className="py-12" gap={2}>
              <Clock className="h-10 w-10 text-muted-foreground/40" />
              <Text color="muted">Tracking initialized — live active user time will appear here automatically.</Text>
            </Flex>
          )}
        </CardContent>
      </Card>

      {/* Row 2b: Active Automation Users (Live Post Context / Campaigns / Icebreakers Adoption) */}
      <Card variant="analytics" padding="lg" className="border-border/60 shadow-sm">
        <CardHeader className="pb-4">
          <Flex between className="items-start gap-4 flex-wrap">
            <div>
              <Flex align="center" gap={2} className="mb-1">
                <Zap className="h-5 w-5 text-emerald-500" />
                <CardTitle className="text-xl font-bold">Active Automation Users</CardTitle>
              </Flex>
              <CardDescription>
                Live view of users actively using Instagram automation, Post Context, Campaigns, and Icebreakers — with user emails and Instagram IDs.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Badge variant="outline" className="text-xs bg-emerald-500/10 text-emerald-600 border-emerald-500/30 font-medium gap-1.5 py-1 px-2.5">
                <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                Live · 10s auto-refresh
              </Badge>
              <Badge variant="outline" className="text-xs font-medium">
                {automationStats?.activeAutomationUsersCount ?? 0} active user{(automationStats?.activeAutomationUsersCount ?? 0) === 1 ? '' : 's'}
              </Badge>
            </div>
          </Flex>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Summary Tiles */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <button
              type="button"
              onClick={() => setAutomationFilter('all')}
              className={`text-left p-4 rounded-xl border transition-colors ${
                automationFilter === 'all'
                  ? 'border-emerald-500/50 bg-emerald-500/5'
                  : 'border-border/60 bg-muted/20 hover:bg-muted/40'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
                <span className="font-medium">Active Automation</span>
                <Users className="h-4 w-4 text-emerald-500" />
              </div>
              <div className="text-2xl font-bold text-foreground">
                {automationStats?.activeAutomationUsersCount ?? 0}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                {userBreakdown.total > 0
                  ? `${(((automationStats?.activeAutomationUsersCount ?? 0) / userBreakdown.total) * 100).toFixed(1)}% of ${userBreakdown.total} users`
                  : 'No registered users'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setAutomationFilter(automationFilter === 'post_context' ? 'all' : 'post_context')}
              className={`text-left p-4 rounded-xl border transition-colors ${
                automationFilter === 'post_context'
                  ? 'border-indigo-500/50 bg-indigo-500/5'
                  : 'border-border/60 bg-muted/20 hover:bg-muted/40'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
                <span className="font-medium">Using Post Context</span>
                <FileText className="h-4 w-4 text-indigo-500" />
              </div>
              <div className="text-2xl font-bold text-indigo-600 dark:text-indigo-400">
                {automationStats?.usingPostContextCount ?? 0}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                {automationStats?.totalActivePostContexts ?? 0} active post context{(automationStats?.totalActivePostContexts ?? 0) === 1 ? '' : 's'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setAutomationFilter(automationFilter === 'campaigns' ? 'all' : 'campaigns')}
              className={`text-left p-4 rounded-xl border transition-colors ${
                automationFilter === 'campaigns'
                  ? 'border-amber-500/50 bg-amber-500/5'
                  : 'border-border/60 bg-muted/20 hover:bg-muted/40'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
                <span className="font-medium">Using Campaigns</span>
                <Megaphone className="h-4 w-4 text-amber-500" />
              </div>
              <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">
                {automationStats?.usingCampaignsCount ?? 0}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                {automationStats?.totalActiveCampaigns ?? 0} active campaign{(automationStats?.totalActiveCampaigns ?? 0) === 1 ? '' : 's'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setAutomationFilter(automationFilter === 'icebreakers' ? 'all' : 'icebreakers')}
              className={`text-left p-4 rounded-xl border transition-colors ${
                automationFilter === 'icebreakers'
                  ? 'border-pink-500/50 bg-pink-500/5'
                  : 'border-border/60 bg-muted/20 hover:bg-muted/40'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
                <span className="font-medium">Using Icebreakers</span>
                <Sparkles className="h-4 w-4 text-pink-500" />
              </div>
              <div className="text-2xl font-bold text-pink-600 dark:text-pink-400">
                {automationStats?.usingIcebreakersCount ?? 0}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                {automationStats?.totalIcebreakersConfigured ?? 0} icebreaker{(automationStats?.totalIcebreakersConfigured ?? 0) === 1 ? '' : 's'} configured
              </div>
            </button>
          </div>

          {/* Filter Pills + Search */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              {[
                { id: 'all' as const, label: `All Active (${automationStats?.activeAutomationUsersCount ?? 0})` },
                { id: 'post_context' as const, label: `Post Context (${automationStats?.usingPostContextCount ?? 0})` },
                { id: 'campaigns' as const, label: `Campaigns (${automationStats?.usingCampaignsCount ?? 0})` },
                { id: 'icebreakers' as const, label: `Icebreakers (${automationStats?.usingIcebreakersCount ?? 0})` },
              ].map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setAutomationFilter(pill.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                    automationFilter === pill.id
                      ? 'bg-foreground text-background border-foreground'
                      : 'bg-background text-muted-foreground border-border/60 hover:text-foreground'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-72">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={automationSearch}
                onChange={(e) => setAutomationSearch(e.target.value)}
                placeholder="Search email or Instagram ID / @handle..."
                className="w-full h-9 pl-8 pr-3 rounded-lg border border-border/60 bg-background text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
              />
            </div>
          </div>

          {/* Users Table */}
          {filteredAutomationUsers.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border border-border/60">
              <table className="w-full text-sm">
                <thead className="bg-muted/40">
                  <tr className="border-b border-border/60 text-xs text-muted-foreground text-left">
                    <th className="py-2.5 px-3 font-medium">User Email</th>
                    <th className="py-2.5 px-3 font-medium">Instagram Account(s) &amp; ID</th>
                    <th className="py-2.5 px-3 font-medium">Automation</th>
                    <th className="py-2.5 px-3 font-medium">Post Context</th>
                    <th className="py-2.5 px-3 font-medium">Campaigns</th>
                    <th className="py-2.5 px-3 font-medium">Icebreakers</th>
                    <th className="py-2.5 px-3 font-medium">Last Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40">
                  {filteredAutomationUsers.map((u) => (
                    <tr key={u.userId} className="hover:bg-muted/20 transition-colors align-top">
                      <td className="py-2.5 px-3 font-medium text-xs text-foreground whitespace-nowrap">
                        {u.email}
                      </td>
                      <td className="py-2.5 px-3">
                        {u.instagramAccounts.length > 0 ? (
                          <div className="space-y-1">
                            {u.instagramAccounts.map((ig) => (
                              <div key={ig.platformUserId} className="flex items-center gap-1.5 flex-wrap text-xs">
                                <Instagram className="h-3.5 w-3.5 text-pink-500 shrink-0" />
                                <span className="font-medium text-foreground">
                                  {ig.username ? `@${ig.username.replace(/^@/, '')}` : ig.displayName || 'Instagram'}
                                </span>
                                <span className="font-mono text-[11px] text-muted-foreground bg-muted/60 px-1.5 py-0.5 rounded">
                                  ID: {ig.platformUserId}
                                </span>
                                {ig.status !== 'connected' && (
                                  <Badge variant="outline" className="text-[10px] text-amber-600 border-amber-500/30">
                                    {ig.status}
                                  </Badge>
                                )}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground italic">No IG connected</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap gap-1">
                          {u.commentsAutoEnabled && (
                            <Badge variant="outline" className="text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30">
                              Comments ON
                            </Badge>
                          )}
                          {u.dmAutoEnabled && (
                            <Badge variant="outline" className="text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30">
                              DM AI ON
                            </Badge>
                          )}
                          {!u.commentsAutoEnabled && !u.dmAutoEnabled && (
                            <span className="text-[11px] text-muted-foreground">Off</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        {u.usingPostContext ? (
                          <Badge variant="outline" className="text-[10px] bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border-indigo-500/30">
                            Active ({u.activePostContextsCount})
                          </Badge>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {u.usingCampaigns ? (
                          <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30">
                            Active ({u.activeCampaignsCount})
                          </Badge>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {u.usingIcebreakers ? (
                          <Badge variant="outline" className="text-[10px] bg-pink-500/10 text-pink-700 dark:text-pink-400 border-pink-500/30">
                            Active ({u.icebreakersCount})
                          </Badge>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-muted-foreground whitespace-nowrap">
                        {u.lastUpdatedAt ? new Date(u.lastUpdatedAt).toLocaleString() : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="py-8 text-center rounded-xl border border-dashed border-border/60 bg-muted/10 text-xs text-muted-foreground">
              {(automationStats?.activeAutomationUsersCount ?? 0) === 0
                ? 'No users currently have active Instagram automation, Post Context, Campaigns, or Icebreakers.'
                : 'No active automation users match the selected filter or search query.'}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Row 3: Plan Distribution + 30-day growth sparkline */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Plan Donut */}
        <Card variant="analytics" padding="lg" className="border-border/60">
          <CardHeader className="pb-2">
            <Flex align="center" gap={2}>
              <PieChart className="h-4 w-4 text-primary" />
              <CardTitle>Plan Distribution</CardTitle>
            </Flex>
            <CardDescription>User count by subscription plan</CardDescription>
          </CardHeader>
          <CardContent>
            <Flex gap={6} className="flex-wrap items-center">
              <div className="shrink-0">
                <DonutChart
                  data={planDonutData}
                  total={userBreakdown.total}
                  cx={90} cy={90} r={66} stroke={16}
                />
              </div>
              <div className="flex-1 min-w-[180px] space-y-2.5">
                {mergedPlanDetails.map(d => (
                  <PlanRow
                    key={d.plan}
                    plan={d.plan}
                    count={d.count}
                    percentage={d.percentage}
                    color={PLAN_COLORS[d.plan] || '#6b7280'}
                    label={PLAN_LABELS[d.plan] || d.plan}
                  />
                ))}
                {mergedPlanDetails.length === 0 && (
                  <Text color="muted" size="sm">No plan data yet</Text>
                )}
              </div>
            </Flex>
          </CardContent>
        </Card>

        {/* 30-Day Registration Growth (Interactive) */}
        <InteractiveSignupChart
          data={regData}
          initialNewUsersCount={userBreakdown.newUsersLast30Days}
        />
      </div>

      {/* Row 4: Posts by Platform */}
      <Card variant="analytics" padding="lg" className="border-border/60">
        <CardHeader className="pb-3">
          <Flex between className="items-center flex-wrap gap-2">
            <div>
              <Flex align="center" gap={2}>
                <BarChart3 className="h-5 w-5 text-blue-500" />
                <CardTitle className="text-xl">Posts Published by Platform</CardTitle>
              </Flex>
              <CardDescription>Number of published posts per social platform (all-time)</CardDescription>
            </div>
            {postsBarData.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                <Badge variant="outline" className="text-xs bg-blue-500/10 text-blue-600 border-blue-500/30 font-medium">
                  {postsBarData.reduce((a, b) => a + b.value, 0).toLocaleString()} published posts
                </Badge>
                {postsBarData[0] && (
                  <Badge variant="outline" className="text-xs font-normal border-border/80">
                    Top: <strong className="ml-1 capitalize">{postsBarData[0].label}</strong>
                    <span className="text-muted-foreground ml-1">
                      ({((postsBarData[0].value / Math.max(postsBarData.reduce((a, b) => a + b.value, 0), 1)) * 100).toFixed(1)}%)
                    </span>
                  </Badge>
                )}
                <Badge variant="outline" className="text-xs text-muted-foreground font-normal">
                  {postsBarData.length} platforms active
                </Badge>
              </div>
            )}
          </Flex>
        </CardHeader>
        <CardContent>
          {postsBarData.length > 0 ? (
            <PlatformPostsBarChart data={postsBarData} />
          ) : (
            <Flex column align="center" className="py-12" gap={2}>
              <BarChart3 className="h-10 w-10 text-muted-foreground/40" />
              <Text color="muted">No published posts yet across platforms</Text>
            </Flex>
          )}
        </CardContent>
      </Card>

      {/* Row 5: Channel usage + Exclusive platform users */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Channel count distribution */}
        <Card variant="analytics" padding="lg" className="border-border/60">
          <CardHeader className="pb-2">
            <Flex align="center" gap={2}>
              <Layers className="h-4 w-4 text-purple-500" />
              <CardTitle>Channel Usage</CardTitle>
            </Flex>
            <CardDescription>How many platforms each user is connected to</CardDescription>
          </CardHeader>
          <CardContent>
            <Flex gap={6} className="flex-wrap items-center">
              <div className="shrink-0">
                <DonutChart
                  data={channelDonutData}
                  total={userBreakdown.total}
                  cx={80} cy={80} r={60} stroke={14}
                />
              </div>
              <div className="flex-1 min-w-[150px] space-y-2">
                <MetricPill label="No platform" value={platformStats.usersWithNoPlatforms} color="#6b7280" />
                <MetricPill label="1 platform only" value={platformStats.oneChannelUsers} color="#10b981" />
                <MetricPill label="2+ platforms" value={platformStats.multiChannelUsers} color="#8b5cf6" />
                {platformStats.usersByPlatformCount.filter(b => b.platformCount >= 3).length > 0 && (
                  <div className="pt-1">
                    {platformStats.usersByPlatformCount.filter(b => b.platformCount >= 3).map(b => (
                      <MetricPill key={b.platformCount} label={`${b.platformCount} platforms`} value={b.users} color="#f59e0b" />
                    ))}
                  </div>
                )}
              </div>
            </Flex>
          </CardContent>
        </Card>

        {/* Platform user reach */}
        <Card variant="analytics" padding="lg" className="border-border/60">
          <CardHeader className="pb-2">
            <Flex align="center" gap={2}>
              <Share2 className="h-4 w-4 text-indigo-500" />
              <CardTitle>Platform Reach</CardTitle>
            </Flex>
            <CardDescription>Users connected to each platform</CardDescription>
          </CardHeader>
          <CardContent>
            {platformStats.platformUserCounts.length > 0 ? (
              <div className="space-y-2">
                {platformStats.platformUserCounts.slice(0, 10).map((p) => {
                  const max = platformStats.platformUserCounts[0]?.users || 1;
                  const pct = ((p.users / Math.max(userBreakdown.total, 1)) * 100).toFixed(0);
                  return (
                    <div key={p.platform} className="flex items-center gap-3">
                      <div className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: getPlatformColor(p.platform) }} />
                      <span className="text-sm font-medium capitalize w-20 shrink-0">{p.platform}</span>
                      <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-700"
                          style={{ width: `${(p.users / max) * 100}%`, background: getPlatformColor(p.platform) }}
                        />
                      </div>
                      <span className="text-sm font-bold w-10 text-right">{p.users}</span>
                      <span className="text-xs text-muted-foreground w-8 text-right">{pct}%</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <Flex column align="center" className="py-8" gap={2}>
                <Share2 className="h-8 w-8 text-muted-foreground/40" />
                <Text color="muted" size="sm">No platform connections yet</Text>
              </Flex>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Row 6: Recent users with Time in Unool & Top Section */}
      {userBreakdown.recentUsers && userBreakdown.recentUsers.length > 0 && (
        <Card variant="analytics" padding="lg" className="border-border/60">
          <CardHeader className="pb-2">
            <Flex align="center" gap={2}>
              <Users className="h-4 w-4 text-primary" />
              <CardTitle>Recent Users & Engagement</CardTitle>
            </Flex>
            <CardDescription>Last 20 registered users with plan, status, time spent, and most active section</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" role="table">
                <thead>
                  <tr className="border-b bg-muted/30">
                    <th className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase">Email</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase">Plan</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase">Time in Unool</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase">Top Section</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase">Joined</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {userBreakdown.recentUsers.slice(0, 20).map((u) => (
                    <tr key={u.id} className="hover:bg-muted/30 transition-colors">
                      <td className="px-3 py-2.5">
                        <span className="font-mono text-xs">{u.email}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge
                          variant="outline"
                          className="text-xs capitalize"
                          style={{ borderColor: PLAN_COLORS[u.plan] + '60', color: PLAN_COLORS[u.plan] }}
                        >
                          {PLAN_LABELS[u.plan] || u.plan}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                          <Clock className="h-3.5 w-3.5" />
                          <span>{u.formattedTimeSpent || '0s'}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant="outline" className="text-xs font-normal">
                          {u.topSection || 'Overview'}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="text-xs text-muted-foreground">
                          {new Date(u.createdAt).toLocaleDateString()}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        {u.isSuspended ? (
                          <Badge variant="destructive" className="text-xs">Suspended</Badge>
                        ) : (
                          <Badge variant="outline" className="text-xs text-emerald-600 border-emerald-500/30">Active</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <p className="text-xs text-muted-foreground text-center">
        Auto-refreshing every 15 seconds · Real live user time tracked per dashboard section
      </p>
    </Box>
  );
}

export default function UserInsightsPage() {
  const [data, setData] = React.useState<Insights | null>(cached?.data || null);
  const [loading, setLoading] = React.useState(!cached?.data);
  const [error, setError] = React.useState<string | null>(null);
  const [lastSync, setLastSync] = React.useState<string>('');

  const fetchData = React.useCallback(async (showLoader = false) => {
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/user-insights', { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to fetch insights');
      const json: Insights = await res.json();
      cached = { data: json, ts: Date.now() };
      setData(json);
      setLastSync(new Date().toLocaleTimeString());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    fetchData(!cached?.data);
    const id = setInterval(() => fetchData(false), 10000);
    return () => clearInterval(id);
  }, [fetchData]);

  if (loading) return <UserInsightsSkeleton />;

  if (error) {
    return (
      <Box className="flex flex-col items-center justify-center py-24 gap-4">
        <Text color="muted" size="lg">Failed to load insights</Text>
        <Button onClick={() => fetchData(true)} variant="outline">
          <RefreshCw className="mr-2 h-4 w-4" /> Retry
        </Button>
      </Box>
    );
  }

  if (!data) return null;

  return (
    <UserInsightsDashboard
      data={data}
      lastSync={lastSync}
      onRefresh={() => fetchData(true)}
    />
  );
}

function UserInsightsSkeleton() {
  return (
    <div className="space-y-6 animate-pulse">
      <div className="flex items-center gap-4">
        <div className="h-9 w-9 rounded-lg bg-muted/60" />
        <div className="space-y-2">
          <div className="h-8 w-48 rounded-lg bg-muted/70" />
          <div className="h-4 w-72 rounded-md bg-muted/50" />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {[...Array(6)].map((_, i) => (
          <div key={i} className="rounded-xl border border-border/60 bg-card p-6 space-y-3">
            <div className="h-4 w-24 rounded-md bg-muted/60" />
            <div className="h-8 w-20 rounded-md bg-muted/80" />
            <div className="h-3 w-16 rounded-md bg-muted/40" />
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-border/60 bg-card p-6 space-y-4">
        <div className="h-6 w-48 rounded-md bg-muted/70" />
        <div className="h-48 rounded-lg bg-muted/30" />
      </div>
    </div>
  );
}
