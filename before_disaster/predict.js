const fs = require("fs");

// Usage:
// node predict.js west_java_logreg_model.json input_data.json

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function predictEarthquakeRisk(inputFeatures, modelData) {
  const {
    feature_columns,
    scaler_mean,
    scaler_scale,
    model_coefficients,
    model_intercept
  } = modelData;

  // Scale features in the same order used during training
  const scaled = feature_columns.map((col, i) => {
    const value = inputFeatures[col];
    if (value === undefined) {
      throw new Error(`Missing input feature: ${col}`);
    }
    return (value - scaler_mean[i]) / scaler_scale[i];
  });

  // Logistic regression score
  let score = model_intercept;
  for (let i = 0; i < scaled.length; i++) {
    score += scaled[i] * model_coefficients[i];
  }

  // Convert to probability
  const probability = sigmoid(score);
  const prediction = probability >= 0.5 ? 1 : 0;

  return {
    probability,
    prediction,
    label: prediction === 1 ? "HIGH" : "LOW"
  };
}

function main() {
  const modelPath = process.argv[2] || "west_java_logreg_model.json";
  const inputPath = process.argv[3] || "input_data.json";

  const modelData = JSON.parse(fs.readFileSync(modelPath, "utf8"));
  const inputData = JSON.parse(fs.readFileSync(inputPath, "utf8"));

  const result = predictEarthquakeRisk(inputData, modelData);

  console.log("Input:", inputData);
  console.log("Result:", result);
}

main();