//! Only recognize the two embedded producer templates. Ordinary S6 prompts still get lyrics.
use super::{CHAT, DIRECTIONS, Direction, ProducerMessage, ProducerRole, Proposals};

// Prefer the last positive request, even if two alternatives occur in the same turn.
// A later explicit rejection also cancels an earlier request for that keyword.
fn last_mention(ideas: &[&str], word: &str) -> Option<(usize, usize, bool)> {
    ideas.iter().enumerate().rev().find_map(|(turn, idea)| {
        let (before, _) = idea.rsplit_once(word)?;
        let rejected = ["不要", "不要用", "不想要", "不用", "去掉", "不是"]
            .iter()
            .any(|prefix| before.trim_end().ends_with(prefix));
        Some((turn, before.len(), rejected))
    })
}

fn preference(ideas: &[&str], words: &[&'static str]) -> Option<(usize, &'static str)> {
    words
        .iter()
        .filter_map(|&word| {
            let (turn, position, rejected) = last_mention(ideas, word)?;
            (!rejected).then_some((turn, position, word))
        })
        .max()
        .map(|(turn, _, word)| (turn, word))
}

pub(crate) fn response(prompt: &str) -> Option<String> {
    let (chat, history) = if let Some(history) = prompt.strip_prefix(CHAT) {
        (true, history)
    } else {
        (false, prompt.strip_prefix(DIRECTIONS)?)
    };
    let messages: Vec<ProducerMessage> = serde_json::from_str(history).ok()?;
    let ideas: Vec<_> = messages
        .iter()
        .filter(|m| m.role == ProducerRole::User)
        .map(|m| m.content.as_str())
        .collect();
    let latest = *ideas.last()?;
    let excerpt = |text: &str| {
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut chars = text.chars();
        let mut short: String = chars.by_ref().take(30).collect();
        if chars.next().is_some() {
            short.push('…');
        }
        short
    };

    let (turn, theme) = preference(
        &ideas,
        &[
            "故乡", "家乡", "回家", "返乡", "想家", "毕业", "告别", "离别", "再见", "雨", "夜",
            "失眠",
        ],
    )
    .unwrap_or((0, ""));
    let story = ideas[turn]
        .split(['，', '。', '；', ',', '\n'])
        .find(|part| part.contains(theme) && !part.trim().is_empty())
        .map(excerpt)
        .unwrap_or_else(|| excerpt(ideas[turn]));
    let (titles, views) = match theme {
        "故乡" | "家乡" | "回家" | "返乡" | "想家" => (
            ["回不去的夏天", "下一站故乡", "门前的灯"],
            [
                "成年后的自己回望童年",
                "返乡列车上的年轻人",
                "等待孩子回家的父母",
            ],
        ),
        "毕业" | "告别" | "离别" | "再见" => (
            ["合照背面", "最后一班校车", "空了的操场"],
            [
                "翻到旧照片的我",
                "即将各奔东西的朋友们",
                "目送大家离开的老树",
            ],
        ),
        "雨" | "夜" | "失眠" => (
            ["窗上的雨", "凌晨两点的街", "城市入睡以后"],
            ["窗边未眠的人", "骑车穿过夜色的我", "从路灯的视角看晚归的人"],
        ),
        _ => (
            ["故事开始的地方", "沿途的风", "写给明天的信"],
            ["多年后的我回忆", "此刻的我们一起讲述", "未来的你回应"],
        ),
    };
    let requested = |words: &[&'static str]| preference(&ideas, words).map(|(_, word)| word);
    let excluded = |word: &str| matches!(last_mention(&ideas, word), Some((_, _, true)));
    let moods = [
        "轻快", "温暖", "忧伤", "遗憾", "安静", "欢快", "怀旧", "悲伤",
    ];
    let voices = ["女声", "男声", "合唱", "纯音乐"];
    let genres = ["民谣", "摇滚", "流行", "爵士", "电子", "氛围音乐"];
    let mood = requested(&moods);
    let voice = requested(&voices);
    let instrument_names = [
        "钢琴",
        "小提琴",
        "木吉他",
        "电吉他",
        "架子鼓",
        "竹笛",
        "口琴",
        "弦乐",
    ];
    // Keep the whole list from the latest instrument request, in the user's order.
    let mut selected = Vec::new();
    if let Some((turn, _)) = preference(&ideas, &instrument_names) {
        let idea = ideas[turn];
        selected.extend(
            instrument_names
                .into_iter()
                .filter(|&name| idea.contains(name) && !excluded(name)),
        );
        selected.sort_by_key(|&name| idea.rfind(name));
    }
    let genre = requested(&genres);

    if chat {
        let summary = if ideas.len() == 1 {
            format!("我想把「{}」留作这首歌的核心。", excerpt(latest))
        } else if turn == ideas.len() - 1 {
            let choices = [genre, mood]
                .into_iter()
                .flatten()
                .chain(selected.iter().copied())
                .chain(voice)
                .collect::<Vec<_>>();
            if choices.is_empty() {
                format!("这次从「{story}」出发。")
            } else {
                format!(
                    "这次从「{story}」出发，保留{}这些元素。",
                    choices.join("、")
                )
            }
        } else {
            format!(
                "保留「{story}」的故事，把「{}」也写进编曲。",
                excerpt(latest)
            )
        };
        let question = if mood.is_none() && (excluded("温暖") || excluded("遗憾")) {
            "你希望听众听完是什么心情？".into()
        } else if mood.is_none() {
            "你想让听众听完觉得温暖，还是有一点遗憾？".into()
        } else if selected.is_empty() {
            "你听见的第一件乐器是什么？".into()
        } else if voice.is_none() {
            "你想听到怎样的歌声，还是更喜欢纯音乐？".into()
        } else {
            format!("你更想从「{}」还是「{}」的视角讲述？", views[0], views[1])
        };
        return Some(summary + &question);
    }

    // Do not reintroduce a rejected preference through a default arrangement.
    let conflicts = |value: &str, words: &[&str]| {
        words
            .iter()
            .any(|word| value.contains(word) && excluded(word))
    };
    let default_genres = ["城市民谣", "华语流行摇滚", "东方氛围音乐"];
    let default_moods = ["温暖、怀旧", "从克制到释放", "安静、悠远"];
    let instruments = [["木吉他", "口琴"], ["电吉他", "架子鼓"], ["弦乐", "竹笛"]];
    let vocals = ["略带沙哑的男声", "明亮有力的女声", "轻柔的气声吟唱"];

    let directions = std::array::from_fn(|i| {
        let mut band = selected.clone();
        for name in instruments[i] {
            if band.len() < 8 && !band.contains(&name) && !excluded(name) {
                band.push(name);
            }
        }
        if band.is_empty() {
            band.push("合成器");
        }
        Direction {
            title: titles[i].into(),
            genre: match genre {
                Some(style) => format!("{style} · {}", ["原声编制", "乐队编制", "氛围编曲"][i]),
                None if conflicts(default_genres[i], &genres) => {
                    ["原声小品", "节奏蓝调", "新古典"][i].into()
                }
                None => default_genres[i].into(),
            },
            mood: match mood {
                Some(m) => format!("{}、{m}", ["亲密", "热烈", "空灵"][i]),
                None if conflicts(default_moods[i], &moods) => ["亲密", "热烈", "空灵"][i].into(),
                None => default_moods[i].into(),
            },
            instruments: band.into_iter().map(String::from).collect(),
            vocals: match voice {
                Some("纯音乐") => "纯音乐，无人声".into(),
                Some(v) => format!("{}{v}", ["贴耳低唱的", "有爆发力的", "轻柔悠长的"][i]),
                None if conflicts(vocals[i], &voices) => {
                    ["贴耳低唱", "有爆发力的高音", "轻柔吟唱"][i].into()
                }
                None => vocals[i].into(),
            },
            perspective: format!("{} · {story}", views[i]),
        }
    });
    serde_json::to_string(&Proposals { directions }).ok()
}
