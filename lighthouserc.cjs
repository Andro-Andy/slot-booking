module.exports = {
  ci: {
    collect: {
      startServerCommand: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
      startServerReadyPattern: 'Local:',
      url: ['http://127.0.0.1:4173/'],
      numberOfRuns: 3,
      settings: {chromeFlags:'--no-sandbox'},
    },
    assert: {
      assertions: {
        // Accessibility is a required gate. Track variable performance as a warning.
        'categories:accessibility': ['error',{minScore:0.90}],
        'categories:performance': ['warn',{minScore:0.75}],
      },
    },
    upload: {target:'filesystem',outputDir:'.lighthouseci/reports'},
  },
};
