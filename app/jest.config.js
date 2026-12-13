module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  roots: ["<rootDir>/__tests__", "<rootDir>/src"],
  testMatch: ["**/__tests__/**/*.test.ts", "**/__tests__/**/*.test.tsx"],
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json"],
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: {
          jsx: "react-jsx",
          esModuleInterop: true,
          allowJs: true,
          strict: true,
          skipLibCheck: true,
        },
      },
    ],
  },
  moduleNameMapper: {
    "^expo-secure-store$": "<rootDir>/__tests__/__mocks__/expo-secure-store.ts",
    "^react-native$": "<rootDir>/__tests__/__mocks__/react-native.ts",
    "^@expo/vector-icons$": "<rootDir>/__tests__/__mocks__/expo-vector-icons.ts",
    "^react-native-svg$": "<rootDir>/__tests__/__mocks__/react-native-svg.ts",
    "\\.(png|jpg|jpeg|webp|gif)$": "<rootDir>/__tests__/__mocks__/fileMock.ts",
  },
};
