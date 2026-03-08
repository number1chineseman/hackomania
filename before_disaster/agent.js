const MOCK_ARTICLES = [
  {
    id: 1,
    title: "Residents in Garut report light tremors felt overnight",
    location: "Garut, West Java",
    date: "2026-03-01",
    source: "West Java Daily",
    summary:
      "Several residents in Garut said they felt weak shaking late at night, though no official earthquake damage was reported.",
  },
  {
    id: 2,
    title: "Researchers observe increased microseismic activity near southern West Java fault zone",
    location: "South West Java",
    date: "2026-03-02",
    source: "Bandung Research Monitor",
    summary:
      "A local geology team reported a short-term rise in small underground seismic signals and recommended closer monitoring.",
  },
  {
    id: 3,
    title: "BMKG monitoring team reviews unusual vibration reports from Sukabumi villages",
    location: "Sukabumi, West Java",
    date: "2026-03-02",
    source: "Regional Alert News",
    summary:
      "Field officers collected reports of repeated faint ground vibration from several villages, but no confirmed damaging quake was recorded.",
  },
  {
    id: 4,
    title: "Magnitude 5.0 earthquake reported off West Java coast, tremors felt inland",
    location: "West Java Coast",
    date: "2026-03-03",
    source: "Indonesia Seismic Wire",
    summary:
      "An offshore earthquake was reported west of Java, with light shaking felt in nearby inland communities.",
  },
  {
    id: 5,
    title: "Aftershock preparedness advisory issued for parts of West Java",
    location: "Cianjur, West Java",
    date: "2026-03-03",
    source: "Civic Safety Bulletin",
    summary:
      "Local authorities advised residents to stay alert following seismic movement in the region and to review evacuation procedures.",
  },
  {
    id: 6,
    title: "Geology students in Bandung publish study on stress buildup patterns in West Java faults",
    location: "Bandung, West Java",
    date: "2026-03-04",
    source: "Campus Science Post",
    summary:
      "A university team released findings suggesting several fault segments in West Java may require closer long-term observation.",
  },
  {
    id: 7,
    title: "West Java governor opens new transport hub in Bandung",
    location: "Bandung, West Java",
    date: "2026-03-01",
    source: "Metro Regional News",
    summary:
      "Officials launched a new public transport interchange aimed at reducing traffic congestion in central Bandung.",
  },
  {
    id: 8,
    title: "Persib supporters celebrate league win across West Java",
    location: "Bandung, West Java",
    date: "2026-03-02",
    source: "Football Today",
    summary:
      "Fans gathered in several cities after the club secured an important victory in the domestic league.",
  },
  {
    id: 9,
    title: "Heavy rain causes flooding in parts of Bogor",
    location: "Bogor, West Java",
    date: "2026-03-03",
    source: "Weather City Desk",
    summary:
      "Flooding affected several neighborhoods after overnight rainfall, disrupting local traffic and schools.",
  },
  {
    id: 10,
    title: "Small businesses in Tasikmalaya report strong holiday sales",
    location: "Tasikmalaya, West Java",
    date: "2026-03-04",
    source: "Market Watch Jabar",
    summary:
      "Retailers said visitor traffic increased during the weekend shopping period.",
  },
];

function classifyArticle(article) {
  const text = `${article.title} ${article.summary}`.toLowerCase();
  const hasConfirmedEvent =
    text.includes("magnitude") ||
    text.includes("earthquake reported") ||
    text.includes("off west java coast");
  const hasPrecursor =
    text.includes("tremor") ||
    text.includes("microseismic") ||
    text.includes("vibration") ||
    text.includes("aftershock") ||
    text.includes("fault") ||
    text.includes("seismic");

  if (hasConfirmedEvent) return "earthquake_event";
  if (hasPrecursor) return "precursor_related";
  return "unrelated";
}

function runLocalAgent() {
  const relevantArticles = [];
  const ignoredArticles = [];
  let score = 0;
  let hasEarthquakeEvent = false;

  for (const article of MOCK_ARTICLES) {
    const label = classifyArticle(article);
    if (label === "earthquake_event") {
      hasEarthquakeEvent = true;
      relevantArticles.push({
        id: article.id,
        title: article.title,
        source: article.source,
        label,
      });
    } else if (label === "precursor_related") {
      relevantArticles.push({
        id: article.id,
        title: article.title,
        source: article.source,
        label,
      });
    } else {
      ignoredArticles.push({
        id: article.id,
        title: article.title,
        source: article.source,
        label,
      });
    }
  }

  if (hasEarthquakeEvent) score += 35;
  score += relevantArticles.filter((row) => row.label === "precursor_related").length * 15;
  score -= ignoredArticles.length * 10;
  score = Math.max(0, Math.min(100, score));

  const decision = score >= 60 ? "alert" : "no_alert";
  const reason =
    decision === "alert"
      ? "Local deterministic classifier found confirmed seismic signals and supporting precursor activity."
      : "Local deterministic classifier did not find enough seismic indicators.";

  return {
    relevant_articles: relevantArticles,
    ignored_articles: ignoredArticles,
    confidence_score: score,
    decision,
    reason,
  };
}

console.log(JSON.stringify(runLocalAgent(), null, 2));
