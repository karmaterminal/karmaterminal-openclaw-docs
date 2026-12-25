require("node:v8").setFlagsFromString("--no-opt");
if (process.env.QA_NOOPT_LOG) try { require("node:fs").appendFileSync(process.env.QA_NOOPT_LOG, `${process.pid} ${process.version} ${process.argv.slice(1, 3).map((x) => x.split("/").pop()).join(" ")}\n`); } catch {}
