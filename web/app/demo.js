/* Fictional demo data: an invented researcher who moved from laser/plasma physics
   into meteorology. Deterministic, so the demo always looks the same. Not real people. */
(function (UI) {
  "use strict";
  UI.demoWorks = function () {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const ME = { given: "Asha", family: "Example", orcid: "0000-0000-0000-0000" };
    const PEOPLE = ["Ravi Kumar", "Lena Fischer", "Tomás Ruiz", "Mei Chen", "Omar Haddad", "Sara Lindqvist", "Kofi Mensah",
      "Priya Nair", "Jonas Berg", "Yuki Tanaka", "Ana Costa", "Daniel Okafor", "Irina Petrova", "Hugo Martin"];
    const physics = [
      ["Laser-induced breakdown spectroscopy of metal alloys", "laser induced breakdown spectroscopy; plasma emission; spectral lines", "Spectrochimica Acta B"],
      ["Electron density diagnostics in laser-produced plasma", "plasma diagnostics; stark broadening; electron density", "Physics of Plasmas"],
      ["Optical emission of femtosecond laser ablation plumes", "femtosecond laser; laser ablation; plasma plume", "Applied Physics A"],
      ["Thermal conductivity of graphene nanoribbons", "phonon transport; thermal conductivity; graphene", "Physical Review B"],
      ["Stark broadening of hydrogen lines in dense plasmas", "stark broadening; spectral line shapes; plasma", "J. Quant. Spectrosc. Radiat. Transfer"],
    ];
    const met = [
      ["Indian summer monsoon rainfall variability and the Madden-Julian oscillation", "monsoon; madden-julian oscillation; rainfall variability; reanalysis", "Climate Dynamics"],
      ["Rapid intensification of tropical cyclones over the Bay of Bengal", "tropical cyclone; rapid intensification; sea surface temperature", "Monthly Weather Review"],
      ["Aerosol optical depth trends from satellite remote sensing over South Asia", "aerosol optical depth; modis; air pollution; remote sensing", "Atmospheric Environment"],
      ["Lidar observations of aerosol layers in the planetary boundary layer", "lidar; aerosol; planetary boundary layer", "Atmos. Meas. Tech."],
      ["Convective precipitation extremes in a regional climate model", "extreme precipitation; regional climate model; convection", "J. Geophys. Res. Atmos."],
      ["Western disturbances and winter precipitation over the Himalaya", "western disturbances; precipitation; himalaya", "Q. J. R. Meteorol. Soc."],
    ];
    const works = [];
    const add = (year, [title, kw, venue], phase) => {
      const n = 2 + Math.floor(rnd() * (phase === "met" ? 7 : 4));
      const others = [];
      while (others.length < n - 1) { const p = pick(PEOPLE); if (!others.includes(p)) others.push(p); }
      const career = (year - 2008) / 17;                       // 0 early -> 1 late
      const pos = career < 0.35 ? 0 : career < 0.6 ? (rnd() < 0.5 ? 0 : Math.floor(rnd() * n)) : n - 1;
      const names = others.slice(); names.splice(Math.min(pos, n - 1), 0, "ME");
      const withRoles = year >= 2012 && rnd() < 0.7;
      const myRoles = career < 0.4 ? ["investigation", "data-curation", "formal-analysis", "writing-original-draft", "visualization"]
        : career < 0.65 ? ["conceptualization", "methodology", "formal-analysis", "writing-original-draft", "writing-review-editing"]
        : ["conceptualization", "supervision", "funding-acquisition", "project-administration", "writing-review-editing"];
      const coRoles = ["investigation", "data-curation", "formal-analysis", "software", "validation", "visualization", "writing-review-editing", "methodology"];
      const authors = names.map((nm) => {
        const roles = !withRoles ? [] : nm === "ME" ? myRoles.filter(() => rnd() < 0.8)
          : coRoles.filter(() => rnd() < 0.35).concat(rnd() < 0.15 ? ["conceptualization"] : []);
        if (nm === "ME") return Object.assign({ name: "Asha Example", roles }, ME);
        const [given, family] = nm.split(" ");
        return { name: nm, given, family, roles };
      });
      // corresponding author: not recorded before 2011; later one per paper, Asha herself more often as her career goes on
      if (year >= 2011) {
        const mine = rnd() < (career < 0.35 ? 0.3 : career < 0.6 ? 0.55 : 0.9);
        const k = mine ? names.indexOf("ME") : names.findIndex((nm) => nm !== "ME");
        authors.forEach((a, i) => (a.corresponding = i === k));
      }
      works.push({ title: title + (works.length % 3 ? "" : ": a case study"), year, venue, keywords: kw.split("; "), authors,
        doi: "10.5555/demo." + (works.length + 1), cited: Math.floor(rnd() * 40 * (2026 - year) / 6),
        oa: { status: pick(["gold", "green", "closed", "hybrid", "bronze"]) }, from: "demo" });
    };
    for (let y = 2008; y <= 2017; y++) for (let k = 0; k < 2 + (y % 2); k++) add(y, pick(physics), "phy");
    for (let y = 2013; y <= 2025; y++) for (let k = 0; k < 2 + (y % 3 === 0 ? 1 : 0); k++) add(y, pick(met), "met");
    return works;
  };
})(globalThis.UI = globalThis.UI || {});
