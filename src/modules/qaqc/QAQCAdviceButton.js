import {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';

import {useToast} from 'react-native-toast-notifications';
import {useSelector} from 'react-redux';

import {ADVICE_TIMEOUT_S, requestAdvice} from './qaqc_funcs';
import QAQCAdvice from './QAQCAdvice';

// A button that generates AI advice for ONE object, on demand.
// scope is 'spot' | 'dataset' | 'project'; id is the spot or dataset id
// (ignored for project scope). One press = one object = one LLM call. The
// local LLM can take tens of seconds, so the button shows a loading state
// for the full duration and never queues work for other objects.
// onGenerated receives the {advice: {...}} payload so the parent can render it.
const QAQCAdviceButton = ({scope, id, onGenerated}) => {
  /* Data Hooks */

  const encodedLogin = useSelector(state => state.user.encoded_login);
  const projectId = useSelector(state => state.project.project?.id);
  const toast = useToast();

  /* Local State */

  const [advice, setAdvice] = useState(null);
  const [loading, setLoading] = useState(false);

  /* Event Handlers */

  const generate = async () => {
    if (loading) return;
    setLoading(true);
    toast.show('Generating AI advice, this can take a minute...',
      {type: 'normal', duration: ADVICE_TIMEOUT_S * 1000, placement: 'top'});
    try {
      const body = await requestAdvice(scope, id, projectId, encodedLogin);
      setAdvice(body.advice);
      if (onGenerated) onGenerated(body.advice);
      toast.dismiss();
    }
    catch (err) {
      console.error('requestAdvice failed', err);
      toast.dismiss();
      toast.show(err.message || 'Could not generate advice.', {type: 'error', duration: 5000});
    }
    finally {
      setLoading(false);
    }
  };

  /* View */

  if (loading) {
    return (
      <View style={styles.row}>
        <Text style={styles.loading}>Generating AI advice…</Text>
      </View>
    );
  }

  return (
    <View style={styles.row}>
      <Text style={styles.label}>AI ADVICE</Text>
      <Text
        accessibilityLabel={`Generate AI advice for this ${scope}`}
        onPress={generate}
        style={styles.button}
      >
        {advice ? '↻ Regenerate' : 'Generate'}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  button: {
    borderColor: '#cfd8dc',
    borderRadius: 4,
    borderWidth: 1,
    color: '#2471a3',
    fontSize: 11,
    fontWeight: '700',
    marginHorizontal: 2,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  label: {
    color: '#555555',
    fontSize: 11,
    fontWeight: '500',
  },
  loading: {
    color: '#2471a3',
    fontSize: 11,
    fontStyle: 'italic',
  },
  row: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 8,
  },
});

export default QAQCAdviceButton;
