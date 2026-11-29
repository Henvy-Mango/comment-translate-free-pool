export type ChineseScript = 'Hans' | 'Hant';

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
    eng: 'en',
    fra: 'fr',
    fre: 'fr',
    deu: 'de',
    ger: 'de',
    spa: 'es',
    por: 'pt',
    ita: 'it',
    rus: 'ru',
    jpn: 'ja',
    kor: 'ko',
    zho: 'zh',
    chi: 'zh',
    cmn: 'zh',
    ara: 'ar',
    hin: 'hi',
    ben: 'bn',
    urd: 'ur',
    fas: 'fa',
    per: 'fa',
    heb: 'he',
    iw: 'he',
    tur: 'tr',
    vie: 'vi',
    tha: 'th',
    ind: 'id',
    in: 'id',
    msa: 'ms',
    may: 'ms',
    nld: 'nl',
    dut: 'nl',
    pol: 'pl',
    ukr: 'uk',
    ces: 'cs',
    cze: 'cs',
    slk: 'sk',
    slo: 'sk',
    dan: 'da',
    swe: 'sv',
    nob: 'nb',
    no: 'nb',
    fin: 'fi',
    ell: 'el',
    gre: 'el',
    ron: 'ro',
    rum: 'ro',
    hun: 'hu',
    bul: 'bg',
    hrv: 'hr',
    srp: 'sr',
    slv: 'sl',
    est: 'et',
    lav: 'lv',
    lit: 'lt',
    fil: 'fil',
    tl: 'fil',
};

const HANS_TAGS = new Set(['zh', 'zh-cn', 'zh-sg', 'zh-hans', 'zh-chs', 'zh-hans-cn', 'zh-hans-sg']);
const HANT_TAGS = new Set(['zh-tw', 'zh-hk', 'zh-mo', 'zh-hant', 'zh-cht', 'zh-hant-tw', 'zh-hant-hk', 'zh-hant-mo']);

export function normalizeChineseLanguageCode(value: string | undefined): string {
    if (!value) {
        return 'auto';
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return 'auto';
    }
    const lower = trimmed.replace(/_/gu, '-').toLowerCase();
    if (lower === 'auto' || lower === 'und') {
        return 'auto';
    }
    if (HANS_TAGS.has(lower)) {
        return 'zh-Hans';
    }
    if (HANT_TAGS.has(lower)) {
        return 'zh-Hant';
    }
    if (lower.startsWith('zh-')) {
        if (lower.includes('-hant') || lower.includes('-tw') || lower.includes('-hk') || lower.includes('-mo') || lower.includes('-cht')) {
            return 'zh-Hant';
        }
        if (lower.includes('-hans') || lower.includes('-cn') || lower.includes('-sg') || lower.includes('-chs')) {
            return 'zh-Hans';
        }
        return 'zh-Hans';
    }
    return trimmed;
}

export function normalizeLanguageCode(value: string | undefined): string {
    if (!value) {
        return '';
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return '';
    }
    const lower = trimmed.replace(/_/gu, '-').toLowerCase();
    if (lower === 'auto' || lower === 'und' || lower === 'unknown' || lower === 'detect') {
        return '';
    }
    if (HANS_TAGS.has(lower)) {
        return 'zh-Hans';
    }
    if (HANT_TAGS.has(lower)) {
        return 'zh-Hant';
    }
    if (lower.startsWith('zh-')) {
        return normalizeChineseLanguageCode(trimmed);
    }
    const parts = lower.split('-').filter(Boolean);
    if (parts.length === 0) {
        return '';
    }
    const primary = LANGUAGE_ALIASES[parts[0]!] ?? parts[0]!;
    if (primary === 'zh') {
        return 'zh-Hans';
    }
    if (primary === 'sr' && parts[1] === 'latn') {
        return 'sr-Latn';
    }
    return primary;
}

export function getChineseScript(value: string | undefined): ChineseScript | undefined {
    const normalized = normalizeLanguageCode(value);
    if (normalized === 'zh-Hans') {
        return 'Hans';
    }
    if (normalized === 'zh-Hant') {
        return 'Hant';
    }
    return undefined;
}

const LANGUAGE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
    auto: '源语言',
    'zh-Hans': '简体中文',
    'zh-Hant': '繁体中文',
    en: '英语',
    ja: '日语',
    ko: '韩语',
    fr: '法语',
    ru: '俄语',
    es: '西班牙语',
    de: '德语',
    pt: '葡萄牙语',
    it: '意大利语',
    ar: '阿拉伯语',
    hi: '印地语',
    bn: '孟加拉语',
    ur: '乌尔都语',
    fa: '波斯语',
    he: '希伯来语',
    tr: '土耳其语',
    vi: '越南语',
    th: '泰语',
    id: '印度尼西亚语',
    ms: '马来语',
    nl: '荷兰语',
    pl: '波兰语',
    uk: '乌克兰语',
    cs: '捷克语',
    sk: '斯洛伐克语',
    da: '丹麦语',
    sv: '瑞典语',
    nb: '书面挪威语',
    fi: '芬兰语',
    el: '希腊语',
    ro: '罗马尼亚语',
    hu: '匈牙利语',
    bg: '保加利亚语',
    hr: '克罗地亚语',
    sr: '塞尔维亚语',
    sl: '斯洛文尼亚语',
    et: '爱沙尼亚语',
    lv: '拉脱维亚语',
    lt: '立陶宛语',
    ta: '泰米尔语',
    te: '泰卢固语',
    mr: '马拉地语',
    gu: '古吉拉特语',
    kn: '卡纳达语',
    ml: '马拉雅拉姆语',
    pa: '旁遮普语',
    ne: '尼泊尔语',
    si: '僧伽罗语',
    sw: '斯瓦希里语',
    fil: '菲律宾语',
};

export function getLanguageDisplayName(code: string | undefined): string {
    if (!code || code.trim().toLowerCase() === 'auto') {
        return '源语言';
    }
    const normalized = normalizeLanguageCode(code);
    if (normalized && LANGUAGE_DISPLAY_NAMES[normalized]) {
        return LANGUAGE_DISPLAY_NAMES[normalized]!;
    }
    const base = normalized.split('-')[0] ?? '';
    return LANGUAGE_DISPLAY_NAMES[base] ?? '';
}

const TRADITIONAL_ONLY_HAN = /[這們語譯設為說從對還樣書門車東發見長電現間題讓氣實圖網邊變進選級應標經簡漢龍馬魚鳥劉吳趙陳張聽讀寫學國體測試時鐘話廣關歡業專叢絲嚴個豐臨麗舉義烏樂喬習鄉買亂爭亞產親億僅價眾優會偉傳傷倫偽黨興養軍農決況凍淨涼減鳳憑擊創別則剛刪劍辦務動勵勞勢區醫華單衛廠廳歷壓厭縣雙疊葉號啟員園圍圓聖場塊聲殼處備復夠頭奪獎婦媽嬰孫寧寶寵審寬賓尋導將層歲島幣師帳簾帶幫慶庫廟廢開異棄彎歸錄當憶懷態總戀惡驚懼慘願戲戶執掃揚護報擔擬擁擇擋揮損換據攝斷舊顯曉暫術機殺雜權條構樹橋檢樓沒淚澤潔淺濟濃潤灣濕滿滅燈靈爐點愛獨獅豬獻畫鹽監蓋盤離種積稱穩窮筆簽類紅紙練組細織終結給絕統繼績續綠編緣縮聯膽勝腦腳臉藝節蒼蘇蘋藥蓮獲營藍補裝褲觀規視覽覺計認記講許論訪證評識詞誠詳該誤請諸諾謀謂謝謹譜貝財質貴費資賽贊轉輪輕載較輔輛輸辭辯達遷過運遠違連遲適遞邏遺鄰鄭釋錢鐵銀鏈鎖錯鏡閃閉問聞閱隊陽陰陣際陸險隨隱難霧靜頁順顧預領頻額顏風飛飯飲館騎騙雞鳴鴨麥齊齒龜與兩貓數確來於裡妳牠]/u;
const SIMPLIFIED_ONLY_HAN = /[这们语译设为说从对还样书门车东发见长电现间题让气实图网边变进选级应标经简汉龙马鱼鸟刘吴赵陈张听读写学国体测试时钟话广关欢业专丛丝严个丰临丽举义乌乐乔习乡买乱争亚产亲亿仅价众优会伟传伤伦伪党兴养军农决况冻净凉减凤凭击创别则刚删剑办务动励劳势区医华单卫厂厅历压厌县双叠叶号启员园围圆圣场块声壳处备复够头夺奖妇妈婴孙宁宝宠审宽宾寻导将层岁岛币师帐帘带帮庆库庙废开异弃弯归录当忆怀态总恋恶惊惧惨愿戏户执扫扬护报担拟拥择挡挥损换据摄断旧显晓暂术机杀杂权条构树桥检楼没泪泽洁浅济浓润湾湿满灭灯灵炉点爱独狮猪献画盐监盖盘离种积称稳穷笔签类红纸练组细织终结给绝统继绩续绿编缘缩联胆胜脑脚脸艺节苍苏苹药莲获营蓝补装裤观规视览觉计认记讲许论访证评识词诚详该误请诸诺谋谓谢谨谱贝材质贵费资赛赞转轮轻载较辅辆输辞辩达迁过运远违连迟适递逻遗邻郑释钱铁银链锁错镜闪闭问闻阅队阳阴阵际陆险随隐难雾静页顺顾预领频额颜风飞饭饮馆骑骗鸡鸣鸭麦齐齿龟与两猫数确来]/u;

export function detectChineseScript(text: string): ChineseScript | undefined {
    if (!/\p{Script=Han}/u.test(text)) {
        return undefined;
    }
    if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) {
        return undefined;
    }
    const hasTrad = TRADITIONAL_ONLY_HAN.test(text);
    const hasSimp = SIMPLIFIED_ONLY_HAN.test(text);
    if (hasTrad && !hasSimp) {
        return 'Hant';
    }
    return 'Hans';
}

export function hasNonLatinHanScript(text: string): boolean {
    return /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}]/u.test(
        text,
    );
}

export function inferSourceLanguage(text: string): string | undefined {
    const trimmed = text.trim();
    if (!trimmed) {
        return undefined;
    }
    if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(trimmed)) {
        return 'ja';
    }
    if (/[\p{Script=Hangul}]/u.test(trimmed)) {
        return 'ko';
    }
    const hanMatches = trimmed.match(/\p{Script=Han}/gu)?.length ?? 0;
    const latinMatches = trimmed.match(/\p{Script=Latin}/gu)?.length ?? 0;
    const cyrillicMatches = trimmed.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
    const arabicMatches = trimmed.match(/\p{Script=Arabic}/gu)?.length ?? 0;
    const hebrewMatches = trimmed.match(/\p{Script=Hebrew}/gu)?.length ?? 0;
    const thaiMatches = trimmed.match(/\p{Script=Thai}/gu)?.length ?? 0;
    const devanagariMatches = trimmed.match(/\p{Script=Devanagari}/gu)?.length ?? 0;
    const greekMatches = trimmed.match(/\p{Script=Greek}/gu)?.length ?? 0;

    if (hanMatches > 0 && hanMatches >= latinMatches) {
        return detectChineseScript(trimmed) === 'Hant' ? 'zh-Hant' : 'zh-Hans';
    }
    if (cyrillicMatches > latinMatches && cyrillicMatches > 1) {
        return 'ru';
    }
    if (arabicMatches > latinMatches && arabicMatches > 1) {
        return 'ar';
    }
    if (hebrewMatches > latinMatches && hebrewMatches > 1) {
        return 'he';
    }
    if (thaiMatches > latinMatches && thaiMatches > 1) {
        return 'th';
    }
    if (devanagariMatches > latinMatches && devanagariMatches > 1) {
        return 'hi';
    }
    if (greekMatches > latinMatches && greekMatches > 1) {
        return 'el';
    }
    if (latinMatches >= 2) {
        return 'en';
    }
    return undefined;
}
