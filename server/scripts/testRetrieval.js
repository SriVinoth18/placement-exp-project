import assert from 'node:assert/strict';
import dns from 'node:dns';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

import { connectDB } from '../config/db.js';
import Company from '../models/Company.js';
import Experience from '../models/Experience.js';
import {
  preprocessQuery,
  preprocessText,
} from '../services/textPreprocessor.js';
import {
  buildQueryVector,
  buildTfIdfIndex,
  buildTfIdfVector,
  computeCosineSimilarity,
  computeDocumentFrequency,
  computeInverseDocumentFrequency,
  computeTermFrequency,
  rankDocuments,
} from '../services/tfidfService.js';
import { createKnowledgeCache } from '../services/knowledgeCache.js';
import {
  retrieveRelevantKnowledge,
  selectTopDistinctResults,
} from '../services/retrievalService.js';
import {
  analyzeCompanyTopics,
  analyzeTopicsFromDocuments,
} from '../services/topicAnalysisService.js';

dns.setServers(['8.8.8.8', '8.8.4.4']);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

async function runSyntheticTests() {
  // 1. Text normalization & technical term preservation
  const techSample =
    'Prepared C, C++, C#, .NET, Node.js, Java, JavaScript, Python, SQL, DBMS, OOPS, OS, CN, DSA, HR, AI, ML, GCD, TCS, NQT.';
  const techTokens = preprocessText(techSample, { expandSynonyms: false });
  for (const expected of [
    'c', 'c++', 'c#', '.net', 'node.js', 'java', 'javascript', 'python',
    'sql', 'dbms', 'oops', 'os', 'cn', 'dsa', 'hr', 'ai', 'ml', 'gcd', 'tcs', 'nqt',
  ]) {
    assert.ok(techTokens.includes(expected), `Expected technical token "${expected}" to be preserved`);
  }

  // 2. TF calculation using known input
  const tf = computeTermFrequency(['java', 'sql', 'java', 'arrays']);
  assert.ok(Math.abs(tf.get('java') - 0.5) < 1e-9, 'TF(java) should be 2/4 = 0.5');
  assert.ok(Math.abs(tf.get('sql') - 0.25) < 1e-9, 'TF(sql) should be 1/4 = 0.25');

  // 3. IDF calculation using known input: log((N + 1) / (DF + 1)) + 1
  const df = computeDocumentFrequency([
    ['java', 'sql'],
    ['java', 'python'],
  ]);
  const idf = computeInverseDocumentFrequency(df, 2);
  const expectedIdfJava = Math.log((2 + 1) / (2 + 1)) + 1; // 1
  const expectedIdfSql = Math.log((2 + 1) / (1 + 1)) + 1; // log(1.5) + 1
  assert.ok(Math.abs(idf.get('java') - expectedIdfJava) < 1e-9);
  assert.ok(Math.abs(idf.get('sql') - expectedIdfSql) < 1e-9);

  // 4. TF-IDF vector generation
  const { vector: tfIdfVec, magnitude: tfIdfMag } = buildTfIdfVector(['java', 'sql', 'sql'], idf);
  assert.ok(Math.abs(tfIdfVec.get('java') - (1 / 3) * expectedIdfJava) < 1e-9);
  assert.ok(Math.abs(tfIdfVec.get('sql') - (2 / 3) * expectedIdfSql) < 1e-9);
  assert.ok(tfIdfMag > 0);

  // 5. Identical vectors produce similarity approximately 1
  const simSame = computeCosineSimilarity(tfIdfVec, tfIdfVec);
  assert.ok(Math.abs(simSame - 1) < 1e-9, `Identical vectors should give similarity ~1, got ${simSame}`);

  // 6. Unrelated vectors produce similarity 0
  const vecA = new Map([['java', 0.8]]);
  const vecB = new Map([['aptitude', 0.8]]);
  assert.equal(computeCosineSimilarity(vecA, vecB), 0);

  // 7. Empty vectors do not produce errors
  assert.equal(computeCosineSimilarity(new Map(), new Map()), 0);
  assert.equal(computeCosineSimilarity(vecA, new Map()), 0);
  const emptyIndex = buildTfIdfIndex([]);
  assert.equal(emptyIndex.totalDocs, 0);
  assert.equal(buildQueryVector('java', emptyIndex).magnitude, 0);

  // 8. Relevant chunks rank above unrelated chunks
  const index = buildTfIdfIndex([
    {
      experienceId: 'e1',
      pageNumber: 1,
      chunkIndex: 0,
      text: 'Round 1 coding assessment asked binary search and dynamic programming on arrays.',
    },
    {
      experienceId: 'e1',
      pageNumber: 2,
      chunkIndex: 1,
      text: 'HR interview covered relocation willingness, teamwork, and strengths.',
    },
  ]);
  const { ranked } = rankDocuments(preprocessQuery('dynamic programming binary search coding'), index);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].doc.chunkIndex, 0);

  // 9. Unknown queries return no relevant results
  const { ranked: unknownRanked } = rankDocuments(
    preprocessQuery('quantum astrophysics spacecraft'),
    index
  );
  assert.equal(unknownRanked.length, 0);

  // 10. Company isolation is maintained
  const companyA = { _id: 'compA', name: 'AlphaCorp', isActive: true };
  const companyB = { _id: 'compB', name: 'BetaCorp', isActive: true };
  const isoCache = createKnowledgeCache({
    processor: async (exp, comp) => ({
      success: true,
      sanitization: { needsReview: false, reviewFlags: [] },
      chunks: [
        {
          companyId: String(comp._id),
          companyName: comp.name,
          experienceId: String(exp._id),
          chunkIndex: 0,
          pageNumber: 1,
          year: 2025,
          role: 'SDE',
          text: `${comp.name} coding round asked graph traversal.`,
        },
      ],
    }),
  });
  const corpusA = await isoCache.getOrBuildCompanyKnowledge({
    company: companyA,
    experiences: [{ _id: 'expA1', company: 'compA', updatedAt: new Date(), downloadCount: 0 }],
  });
  const corpusB = await isoCache.getOrBuildCompanyKnowledge({
    company: companyB,
    experiences: [{ _id: 'expB1', company: 'compB', updatedAt: new Date(), downloadCount: 0 }],
  });
  assert.ok(corpusA.eligibleChunks.every((c) => c.companyId === 'compA'));
  assert.ok(corpusB.eligibleChunks.every((c) => c.companyId === 'compB'));

  // 11. Duplicate chunk handling
  const dupTokens = preprocessText('Round 1 online assessment asked binary search and palindrome check');
  const dupSelected = selectTopDistinctResults(
    [
      {
        doc: { experienceId: 'e1', pageNumber: 1, chunkIndex: 0, year: 2025, role: 'SDE', text: 'chunk 1' },
        tokens: dupTokens,
        similarityScore: 0.9,
      },
      {
        doc: { experienceId: 'e1', pageNumber: 1, chunkIndex: 1, year: 2025, role: 'SDE', text: 'chunk 1 overlap' },
        tokens: dupTokens,
        similarityScore: 0.85,
      },
      {
        doc: { experienceId: 'e1', pageNumber: 2, chunkIndex: 2, year: 2025, role: 'SDE', text: 'HR questions' },
        tokens: preprocessText('HR questions relocation strengths weaknesses'),
        similarityScore: 0.4,
      },
    ],
    4
  );
  assert.equal(dupSelected.length, 2, 'Near-duplicate overlapping chunk should be suppressed');

  // 12. Cache hits, downloadCount non-invalidation, asset invalidation, and concurrency
  let processCalls = 0;
  const mockCache = createKnowledgeCache({
    maxEntries: 2,
    concurrencyLimit: 2,
    processor: async (exp, comp) => {
      processCalls += 1;
      return {
        success: true,
        sanitization: { needsReview: false, reviewFlags: [] },
        chunks: [
          {
            companyId: String(comp._id),
            companyName: comp.name,
            experienceId: String(exp._id),
            chunkIndex: 0,
            pageNumber: 1,
            year: 2025,
            role: 'Engineer',
            text: `Experience ${exp._id} discussed SQL joins and OOPS.`,
          },
        ],
      };
    },
  });

  const baseUpdated = new Date('2026-01-01T00:00:00Z');
  const expV1 = {
    _id: 'exp1',
    company: 'c1',
    cloudinaryPublicId: 'pub_v1',
    cloudinaryUrl: 'https://res.cloudinary.com/demo/raw/upload/v1.pdf',
    year: 2025,
    role: 'Engineer',
    downloadCount: 3,
    updatedAt: baseUpdated,
  };
  const comp1 = { _id: 'c1', name: 'MockCo', isActive: true };

  const firstBuild = await mockCache.getOrBuildCompanyKnowledge({ company: comp1, experiences: [expV1] });
  assert.equal(firstBuild.cacheHit, false);
  assert.equal(processCalls, 1);

  // Download count update alone should NOT invalidate cache
  const afterDownload = await mockCache.getOrBuildCompanyKnowledge({
    company: comp1,
    experiences: [{ ...expV1, downloadCount: 4, updatedAt: new Date('2026-01-02T00:00:00Z') }],
  });
  assert.equal(afterDownload.cacheHit, true);
  assert.equal(processCalls, 1, 'downloadCount-only update must reuse cached knowledge');

  // Asset replacement SHOULD invalidate cache
  const afterReplace = await mockCache.getOrBuildCompanyKnowledge({
    company: comp1,
    experiences: [{ ...expV1, cloudinaryPublicId: 'pub_v2', updatedAt: new Date('2026-01-03T00:00:00Z') }],
  });
  assert.equal(afterReplace.cacheHit, false);
  assert.equal(processCalls, 2, 'Replaced PDF asset must invalidate cache');

  // 13. Topic frequency counts distinct experiences
  const topicSummary = analyzeTopicsFromDocuments([
    {
      experienceId: 'expA',
      combinedText: 'Java Java Java SQL DBMS. Round 2 also had Java and SQL.',
    },
    {
      experienceId: 'expB',
      combinedText: 'Python and NoSQL with JavaScript frontend questions.',
    },
  ]);
  const javaEntry = topicSummary.topics.find((t) => t.topic === 'Java');
  const sqlEntry = topicSummary.topics.find((t) => t.topic === 'SQL');
  assert.equal(topicSummary.totalExperiences, 2);
  assert.equal(javaEntry?.mentionCount, 1, 'Repeated Java in expA must count once; JavaScript in expB must not match Java');
  assert.equal(javaEntry?.percentage, 50);
  assert.equal(sqlEntry?.mentionCount, 1, 'NoSQL in expB must not match SQL');

  // 14. Privacy-flagged content is excluded
  const privacyCache = createKnowledgeCache({
    processor: async (exp, comp) => ({
      success: true,
      sanitization: {
        needsReview: exp._id === 'flagged',
        reviewFlags: exp._id === 'flagged' ? [{ type: 'SELF_INTRODUCTION_PHRASE', pageNumber: 1, count: 1 }] : [],
      },
      chunks: [
        {
          companyId: String(comp._id),
          companyName: comp.name,
          experienceId: String(exp._id),
          chunkIndex: 0,
          pageNumber: 1,
          year: 2025,
          role: 'SDE',
          text: exp._id === 'flagged' ? 'Flagged private text' : 'Clean technical text',
        },
      ],
    }),
  });
  const privacyCorpus = await privacyCache.getOrBuildCompanyKnowledge({
    company: comp1,
    experiences: [
      { _id: 'flagged', company: 'c1', updatedAt: baseUpdated, downloadCount: 0 },
      { _id: 'clean', company: 'c1', updatedAt: baseUpdated, downloadCount: 0 },
    ],
  });
  assert.equal(privacyCorpus.excludedForPrivacy, 1);
  assert.equal(privacyCorpus.eligibleChunks.length, 1);
  assert.equal(privacyCorpus.eligibleChunks[0].experienceId, 'clean');

  // 15. Java and JavaScript remain distinct in TF-IDF retrieval as well
  const langIndex = buildTfIdfIndex([
    { experienceId: 'eJava', pageNumber: 1, chunkIndex: 0, text: 'Java spring boot multithreading collections' },
    { experienceId: 'eJs', pageNumber: 1, chunkIndex: 0, text: 'JavaScript react closures promises' },
  ]);
  const { ranked: javaOnly } = rankDocuments(preprocessQuery('Java collections'), langIndex);
  assert.equal(javaOnly.length, 1);
  assert.equal(javaOnly[0].doc.experienceId, 'eJava');

  console.log('Synthetic retrieval, TF-IDF, cache, privacy, and topic tests: All 15 checks passed');
}

async function selectTargetCompany() {
  const tcs = await Company.findOne({ name: /tcs/i, isActive: true }).select('_id name').lean();
  if (tcs) {
    const hasExp = await Experience.exists({ company: tcs._id });
    if (hasExp) return tcs;
  }

  const anyExp = await Experience.findOne({
    $or: [
      { cloudinaryUrl: { $exists: true, $ne: '' } },
      { pdfUrl: { $exists: true, $ne: '' } },
    ],
  })
    .select('company')
    .lean();

  if (!anyExp) return null;
  return Company.findOne({ _id: anyExp.company, isActive: true }).select('_id name').lean();
}

async function runLiveTest() {
  await runSyntheticTests();

  let dbConnected = false;
  try {
    await connectDB();
    dbConnected = true;
    console.log('\n--- Live Read-Only Retrieval Test ---');
    console.log('MongoDB connection: Successful');

    const company = await selectTargetCompany();
    if (!company) {
      console.log('Status: No active company with experience PDFs found.');
      process.exitCode = 1;
      return;
    }

    const queries = [
      'What coding questions were asked?',
      'What HR questions were asked?',
      'What aptitude topics were covered?',
      'What programming problems should I prepare?',
      'Quantum astrophysics orbital propulsion mechanics',
      'What coding questions were asked?', // Repeated query to verify cache reuse
    ];

    let summaryPrinted = false;
    for (let i = 0; i < queries.length; i++) {
      const query = queries[i];
      const res = await retrieveRelevantKnowledge({
        companyId: company._id,
        query,
        topK: 4,
        maxExperiences: 3,
      });

      if (!summaryPrinted) {
        console.log(`Company: ${res.companyName || company.name}`);
        console.log(`Experiences processed: ${res.processedExperiences || 0} (of ${res.totalExperiences || 0}, failed: ${res.failedExperiences || 0}, excluded for privacy: ${res.excludedForPrivacy || 0})`);
        console.log(`Eligible sanitized chunks: ${res.totalChunks || 0}`);
        summaryPrinted = true;
      }

      const pages = res.results.map((r) => `p.${r.pageNumber}`).join(', ') || 'None';
      const scores = res.results.map((r) => r.similarityScore).join(', ') || 'None';

      console.log(`\nQuery ${i + 1}: "${query}"`);
      console.log(`  Status: ${res.status}`);
      console.log(`  Cache: ${res.cacheHit ? 'HIT' : 'MISS'}`);
      console.log(`  Processing time: ${res.processingTimeMs} ms`);
      console.log(`  Results returned: ${res.results.length}`);
      console.log(`  Relevant pages: ${pages}`);
      console.log(`  Similarity scores: ${scores}`);
    }

    const topicAnalysis = await analyzeCompanyTopics({
      companyId: company._id,
      maxExperiences: 3,
    });

    console.log('\n--- Topic Frequency Summary ---');
    console.log(`Cache: ${topicAnalysis.cacheHit ? 'HIT' : 'MISS'}`);
    console.log(`Distinct experiences analyzed: ${topicAnalysis.totalExperiences}`);
    if (topicAnalysis.sampleSizeWarning) {
      console.log(`Note: ${topicAnalysis.sampleSizeWarning}`);
    }
    if (topicAnalysis.topics.length === 0) {
      console.log('Topics mentioned: None matched dictionary');
    } else {
      for (const item of topicAnalysis.topics) {
        console.log(`  - ${item.topic}: ${item.mentionCount}/${item.totalExperiences} (${item.percentage}%)`);
      }
    }
  } catch (err) {
    if (!dbConnected) {
      console.log('MongoDB connection: Failed');
    }
    console.error(`Live test error [${err?.code || 'ERROR'}]: ${err?.message || 'Unexpected failure'}`);
    process.exitCode = 1;
  } finally {
    if (dbConnected) {
      await mongoose.disconnect();
    }
  }
}

runLiveTest();
